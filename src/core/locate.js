// Finds the editor line for a path such as spec.template.spec.containers[0].env[1]
// by walking the YAML text by indentation. When a key does not exist (for
// example a missing readinessProbe) it returns the deepest line that does.

const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) => line.trim() === '' || line.trim().startsWith('#');
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function locatePath(lines, path) {
  let found = lines.findIndex((l) => !isBlank(l));
  if (found < 0) return 0;
  let pos = -1; // index of the line that owns the current block (-1 = document root)
  let blockIndent = -1; // content of the current block is indented more than this
  for (const key of path) {
    let hit = -1;
    if (typeof key === 'number') {
      let count = -1;
      let itemIndent = null;
      for (let i = pos + 1; i < lines.length; i += 1) {
        const l = lines[i];
        if (isBlank(l)) continue;
        const ind = indentOf(l);
        const isItem = l.trimStart().startsWith('- ') || l.trim() === '-';
        if (itemIndent === null) {
          if (!isItem || ind < blockIndent) break;
          itemIndent = ind;
        }
        if (ind < itemIndent || (ind === itemIndent && !isItem)) break;
        if (ind === itemIndent && isItem) {
          count += 1;
          if (count === key) { hit = i; blockIndent = ind; break; }
        }
      }
    } else {
      const re = new RegExp(`^(\\s*)(- )?["']?${escape(String(key))}["']?\\s*:(\\s|$)`);
      for (let i = Math.max(pos, 0); i < lines.length; i += 1) {
        const l = lines[i];
        if (isBlank(l)) continue;
        const m = re.exec(l);
        const keyIndent = m ? m[1].length + (m[2] ? 2 : 0) : -1;
        if (i > pos && indentOf(l) <= blockIndent && !(m && keyIndent > blockIndent)) break;
        if (m && keyIndent > blockIndent && (i > pos || m[2])) { hit = i; blockIndent = keyIndent; break; }
      }
    }
    if (hit < 0) break;
    found = hit;
    pos = hit;
  }
  return found;
}
