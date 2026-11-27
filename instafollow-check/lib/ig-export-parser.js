/**
 * Parses Instagram's official "Download Your Information" exports:
 * - Multiple or single JSON files (followers_1.json, followers_2.json, following.json)
 * - Direct .zip archive containing connections/followers_and_following/*.json
 *
 * Zero external dependencies: uses DataView + native DecompressionStream('deflate-raw').
 */

import { deduplicateUsers } from './storage.js';

const EOCD_SIGNATURE = 0x06054b50;
const CD_SIGNATURE = 0x02014b50;
const LFH_SIGNATURE = 0x04034b50;

/**
 * Extracts username from an Instagram export profile URL, e.g.
 * "https://www.instagram.com/_u/someone" or "https://www.instagram.com/someone"
 */
export function parseUsernameFromHref(href) {
  if (!href || typeof href !== 'string') return '';
  try {
    const url = new URL(href);
    const segments = url.pathname.split('/').filter(Boolean);
    if (segments.length === 0) return '';
    if (segments[0] === '_u' && segments[1]) return segments[1];
    return segments[0];
  } catch {
    return '';
  }
}

/**
 * Extracts normalized user objects from any Instagram export JSON structure.
 * Supports 2022-2026 formats:
 * - Followers: Array[...] OR { relationships_followers: [...] }
 * - Following: { relationships_following: [...] } OR Array[...]
 * - Item username in `string_list_data[0].value`, `title`, or `string_list_data[0].href`
 */
export function extractUsersFromInstagramJson(parsedJson, listHint = null) {
  let rawItems = [];

  if (Array.isArray(parsedJson)) {
    rawItems = parsedJson;
  } else if (parsedJson && typeof parsedJson === 'object') {
    if (listHint === 'followers' && Array.isArray(parsedJson.relationships_followers)) {
      rawItems = parsedJson.relationships_followers;
    } else if (listHint === 'following' && Array.isArray(parsedJson.relationships_following)) {
      rawItems = parsedJson.relationships_following;
    } else if (Array.isArray(parsedJson.relationships_followers)) {
      rawItems = parsedJson.relationships_followers;
    } else if (Array.isArray(parsedJson.relationships_following)) {
      rawItems = parsedJson.relationships_following;
    } else {
      // Fallback: pick first array property if present
      for (const value of Object.values(parsedJson)) {
        if (Array.isArray(value)) {
          rawItems = value;
          break;
        }
      }
    }
  }

  const users = [];
  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const entry = Array.isArray(item.string_list_data) ? item.string_list_data[0] : null;
    const username = String(
      entry?.value ||
      item.title ||
      parseUsernameFromHref(entry?.href) ||
      item.username ||
      ''
    ).trim().replace(/^@/, '');

    if (!username) continue;
    users.push({
      id: item.id ? String(item.id) : '',
      u: username,
      n: '',
      v: 0,
      p: 0
    });
  }
  return users;
}

/**
 * Minimal pure-JS ZIP reader using Central Directory + Web DecompressionStream.
 * @param {ArrayBuffer} buffer
 * @returns {Promise<Array<{name: string, text: () => Promise<string>}>>}
 */
export async function readZipEntries(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  if (bytes.length < 22) {
    throw new Error('File is too small to be a valid ZIP archive.');
  }

  // Locate End of Central Directory (scan backwards from end, up to 64KB comment size + 22)
  const minOffset = Math.max(0, bytes.length - 65557);
  let eocdOffset = -1;
  for (let pos = bytes.length - 22; pos >= minOffset; pos -= 1) {
    if (view.getUint32(pos, true) === EOCD_SIGNATURE) {
      eocdOffset = pos;
      break;
    }
  }

  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP file (End of Central Directory not found).');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  const decoder = new TextDecoder('utf-8');
  const entries = [];
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== CD_SIGNATURE) {
      break;
    }
    const compressionMethod = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const fileNameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + fileNameLen));
    cursor += 46 + fileNameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue; // skip directory entries

    entries.push({
      name,
      async text() {
        if (view.getUint32(localHeaderOffset, true) !== LFH_SIGNATURE) {
          throw new Error(`Corrupt local header for ${name}`);
        }
        const lfhNameLen = view.getUint16(localHeaderOffset + 26, true);
        const lfhExtraLen = view.getUint16(localHeaderOffset + 28, true);
        const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
        const compressedSlice = bytes.subarray(dataStart, dataStart + compressedSize);

        if (compressionMethod === 0) {
          return decoder.decode(compressedSlice);
        }
        if (compressionMethod === 8) {
          if (typeof DecompressionStream !== 'function') {
            throw new Error('Browser does not support DecompressionStream for compressed ZIP files.');
          }
          const ds = new DecompressionStream('deflate-raw');
          const stream = new Blob([compressedSlice]).stream().pipeThrough(ds);
          const decompressedBuffer = await new Response(stream).arrayBuffer();
          return decoder.decode(decompressedBuffer);
        }
        throw new Error(`Unsupported ZIP compression method (${compressionMethod}) for ${name}`);
      }
    });
  }

  return entries;
}

function classifyExportFileName(fileName) {
  const base = fileName.split('/').pop()?.toLowerCase() || '';
  if (/^followers(_\d+)?\.json$/.test(base)) return 'followers';
  if (/^following(_\d+)?\.json$/.test(base)) return 'following';
  return null;
}

/**
 * Parses an array of File-like objects (`{ name, text(), arrayBuffer() }`)
 * from an `<input type="file">` or drag-and-drop event.
 * Accepts either a `.zip` export OR `.json` files (`followers_1.json`, `following.json`, etc.).
 */
export async function parseInstagramExportFiles(files) {
  const fileList = Array.from(files || []);
  if (fileList.length === 0) {
    throw new Error('Please select your Instagram .zip export or followers/following .json files.');
  }

  const followersRaw = [];
  const followingRaw = [];
  let foundFollowersFile = false;
  let foundFollowingFile = false;

  for (const file of fileList) {
    const lowerName = (file.name || '').toLowerCase();

    if (lowerName.endsWith('.zip')) {
      const buffer = await file.arrayBuffer();
      const entries = await readZipEntries(buffer);
      for (const entry of entries) {
        const kind = classifyExportFileName(entry.name);
        if (!kind) continue;
        const content = await entry.text();
        const json = JSON.parse(content);
        if (kind === 'followers') {
          foundFollowersFile = true;
          followersRaw.push(...extractUsersFromInstagramJson(json, 'followers'));
        } else if (kind === 'following') {
          foundFollowingFile = true;
          followingRaw.push(...extractUsersFromInstagramJson(json, 'following'));
        }
      }
      continue;
    }

    if (lowerName.endsWith('.json')) {
      const content = await file.text();
      const json = JSON.parse(content);
      let kind = classifyExportFileName(lowerName);

      if (!kind && json && typeof json === 'object' && !Array.isArray(json)) {
        if (Array.isArray(json.relationships_followers)) kind = 'followers';
        else if (Array.isArray(json.relationships_following)) kind = 'following';
      }

      if (kind === 'followers') {
        foundFollowersFile = true;
        followersRaw.push(...extractUsersFromInstagramJson(json, 'followers'));
      } else if (kind === 'following') {
        foundFollowingFile = true;
        followingRaw.push(...extractUsersFromInstagramJson(json, 'following'));
      }
    }
  }

  if (!foundFollowersFile || !foundFollowingFile) {
    const missing = [];
    if (!foundFollowersFile) missing.push('followers_1.json');
    if (!foundFollowingFile) missing.push('following.json');
    throw new Error(
      `Missing ${missing.join(' and ')}. Upload the Instagram export .zip or select both followers_1.json and following.json.`
    );
  }

  return {
    followers: deduplicateUsers(followersRaw),
    following: deduplicateUsers(followingRaw)
  };
}
