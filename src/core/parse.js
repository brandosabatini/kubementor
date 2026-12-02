import { load, dump } from '../../vendor/js-yaml.mjs';
import { isObject } from './k8s.js';
import { locatePath } from './locate.js';

export const MAX_INPUT_BYTES = 512 * 1024;

/**
 * Splits a multi-document YAML string on `---` separators while remembering
 * the 1-based line on which each document starts, so errors can point at the
 * right place in the editor.
 */
export function splitDocuments(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const chunks = [];
  let current = [];
  let startLine = 1;
  lines.forEach((line, i) => {
    if (/^---(\s.*)?$/.test(line)) {
      chunks.push({ text: current.join('\n'), startLine });
      current = [];
      startLine = i + 2;
      return;
    }
    current.push(line);
  });
  chunks.push({ text: current.join('\n'), startLine });
  return chunks.filter((c) => c.text.split('\n').some((l) => l.trim() !== '' && !l.trim().startsWith('#')));
}

/**
 * Parses Kubernetes manifests. Never throws: syntax problems are returned in
 * `errors` so one broken document does not hide the others.
 */
export function parseManifests(text) {
  const resources = [];
  const errors = [];
  if (typeof text !== 'string') {
    return { resources, errors: [{ message: 'Input must be text.', line: 1 }] };
  }
  if (new TextEncoder().encode(text).length > MAX_INPUT_BYTES) {
    return { resources, errors: [{ message: `Input is larger than ${MAX_INPUT_BYTES / 1024} KB.`, line: 1 }] };
  }
  splitDocuments(text).forEach((chunk) => {
    let value;
    try {
      value = load(chunk.text, { json: false });
    } catch (err) {
      const line = chunk.startLine + (err.mark && Number.isInteger(err.mark.line) ? err.mark.line : 0);
      errors.push({ message: `YAML syntax error: ${err.reason || err.message}`, line });
      return;
    }
    if (value === null || value === undefined) return;
    const items = isObject(value) && value.kind === 'List' && Array.isArray(value.items) ? value.items : [value];
    items.forEach((obj) => {
      if (!isObject(obj)) {
        errors.push({ message: 'This document is not a Kubernetes object (expected a mapping with apiVersion and kind).', line: chunk.startLine });
        return;
      }
      if (!obj.kind || !obj.apiVersion) {
        errors.push({
          message: `Missing ${!obj.apiVersion ? 'apiVersion' : 'kind'}: every Kubernetes object needs both apiVersion and kind.`,
          line: chunk.startLine,
        });
        return;
      }
      const lines = chunk.text.split('\n');
      const single = items.length === 1;
      resources.push({
        index: resources.length,
        line: chunk.startLine + (single ? locatePath(lines, []) : 0),
        obj,
        // Maps a path inside this object to an editor line (best effort).
        lineOf: (path) => (single ? chunk.startLine + locatePath(lines, path) : chunk.startLine),
      });
    });
  });
  return { resources, errors };
}

/** Serialises objects back into a multi-document YAML string. */
export function stringifyManifests(objects) {
  return objects
    .map((obj) => dump(obj, { lineWidth: -1, noRefs: true, sortKeys: false }).trimEnd())
    .join('\n---\n')
    .concat('\n');
}
