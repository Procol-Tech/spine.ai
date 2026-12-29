/** Small JSON helpers shared by the capture, the converter, the runner and the Postman export. */

/** Read a dotted path (arrays by index): get({a:[{b:1}]}, "a.0.b") === 1. "" is the value itself. */
export function getPath(v: unknown, path: string): unknown {
  if (!path) return v;
  let cur: any = v;
  for (const k of path.split(".")) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[k];
  }
  return cur;
}

/** Every scalar leaf with its dotted path. Depth- and count-limited so a huge response stays cheap. */
export function leaves(v: unknown, max = 5000, depth = 12): Array<{ path: string; value: string | number | boolean }> {
  const out: Array<{ path: string; value: string | number | boolean }> = [];
  const walk = (x: unknown, p: string, d: number) => {
    if (out.length >= max || d > depth) return;
    if (x === null || x === undefined) return;
    if (typeof x === "object") {
      if (Array.isArray(x)) x.forEach((y, i) => walk(y, p ? `${p}.${i}` : String(i), d + 1));
      else for (const [k, y] of Object.entries(x as Record<string, unknown>)) walk(y, p ? `${p}.${k}` : k, d + 1);
      return;
    }
    if (typeof x === "string" || typeof x === "number" || typeof x === "boolean") out.push({ path: p, value: x });
  };
  walk(v, "", 0);
  return out;
}

/** Parse JSON; a body cut off mid-way (old recordings kept 4,000 characters) is closed at its last complete value. */
export function parseLoose(s: unknown): unknown {
  if (typeof s !== "string") return s;
  const t = s.replace(/…$/, "").trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    /* fall through */
  }
  if (!/^[[{]/.test(t)) return s;
  // walk the text: remember the stack at every point where everything before it is complete (just before a ","
  // or just after a "}" / "]"), then cut at the last such point and close what is still open
  const stack: string[] = [];
  let inStr = false, esc = false, cut = -1, cutStack: string[] = [];
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{" || ch === "[") stack.push(ch === "{" ? "}" : "]");
    else if (ch === "}" || ch === "]") {
      stack.pop();
      cut = i + 1;
      cutStack = [...stack];
    } else if (ch === ",") {
      cut = i;
      cutStack = [...stack];
    }
  }
  if (cut < 0) return s;
  try {
    return JSON.parse(t.slice(0, cut) + cutStack.reverse().join(""));
  } catch {
    return s;
  }
}

/** Replace every "{{name}}" in a string / deep value. A string that is exactly "{{name}}" takes the variable's type. */
export function fill(v: unknown, vars: Record<string, unknown>, missing?: (name: string) => void): unknown {
  if (typeof v === "string") {
    const whole = v.match(/^\{\{([$\w.-]+)\}\}$/);
    if (whole) {
      if (whole[1] in vars) return vars[whole[1]];
      missing?.(whole[1]);
      return v;
    }
    return v.replace(/\{\{([$\w.-]+)\}\}/g, (m, k) => {
      if (k in vars) return String(vars[k]);
      missing?.(k);
      return m;
    });
  }
  if (Array.isArray(v)) return v.map((x) => fill(x, vars, missing));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x, vars, missing)]));
  return v;
}

/** Deep-equal for JSON values. */
export function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
