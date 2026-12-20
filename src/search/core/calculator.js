/**
 * Safe, zero-eval arithmetic expression evaluator for the Search widget.
 * Supports +, -, *, /, %, ^, parentheses, constants (pi, e), and basic math functions.
 */

const CONSTANTS = {
  pi: Math.PI,
  e: Math.E,
};

const FUNCTIONS = {
  sqrt: (x) => Math.sqrt(x),
  abs: (x) => Math.abs(x),
  round: (x) => Math.round(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  sin: (x) => Math.sin(x),
  cos: (x) => Math.cos(x),
  tan: (x) => Math.tan(x),
  log: (x) => Math.log10(x),
  ln: (x) => Math.log(x),
  pow: (a, b) => Math.pow(a, b),
};

const OPERATOR_PATTERN = /[+\-*/%^×÷]/;

/**
 * Tokenize an arithmetic expression string.
 * @param {string} raw
 * @returns {Array<{ type: string, value: string|number }>|null}
 */
function tokenize(raw) {
  const normalized = raw
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-")
    .trim();

  if (!normalized || normalized.length > 160) return null;

  const tokens = [];
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // Number literal (supports decimals and leading dot like .5)
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(normalized[i + 1] || ""))) {
      let numStr = "";
      let seenDot = false;
      while (i < normalized.length) {
        const c = normalized[i];
        if (/[0-9]/.test(c)) {
          numStr += c;
          i += 1;
        } else if (c === "." && !seenDot) {
          seenDot = true;
          numStr += c;
          i += 1;
        } else {
          break;
        }
      }
      // Reject IPv4-like sequences such as 192.168.1.1
      if (normalized[i] === ".") return null;
      const val = Number(numStr);
      if (!Number.isFinite(val)) return null;
      tokens.push({ type: "num", value: val });
      continue;
    }

    // Identifiers (constants or functions)
    if (/[a-zA-Z]/.test(ch)) {
      let ident = "";
      while (i < normalized.length && /[a-zA-Z]/.test(normalized[i])) {
        ident += normalized[i];
        i += 1;
      }
      const lower = ident.toLowerCase();
      if (Object.hasOwn(CONSTANTS, lower)) {
        tokens.push({ type: "num", value: CONSTANTS[lower] });
      } else if (Object.hasOwn(FUNCTIONS, lower)) {
        tokens.push({ type: "fn", value: lower });
      } else {
        return null;
      }
      continue;
    }

    if ("+-*/%^".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }

    if (ch === "(" || ch === ")" || ch === ",") {
      tokens.push({ type: ch, value: ch });
      i += 1;
      continue;
    }

    return null;
  }

  return tokens;
}

/**
 * Format a finite floating-point result without IEEE-754 noise (e.g. 0.1 + 0.2 -> "0.3").
 * @param {number} num
 * @returns {string}
 */
function formatCalcNumber(num) {
  const cleaned = Number(num.toPrecision(12));
  return Object.is(cleaned, -0) ? "0" : String(cleaned);
}

/**
 * Evaluate a math expression if the input looks like a genuine calculation.
 * Returns null for plain numbers, URLs, or invalid/non-math text.
 *
 * @param {string} raw
 * @returns {{ expression: string, value: number, formatted: string }|null}
 */
export function evaluateMathExpression(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Require at least one operator or function call so bare numbers like "2026" don't trigger
  const hasOperator = OPERATOR_PATTERN.test(trimmed);
  const hasFunctionCall = /[a-zA-Z]+\s*\(/.test(trimmed);
  if (!hasOperator && !hasFunctionCall) return null;

  const tokens = tokenize(trimmed);
  if (!tokens || tokens.length === 0) return null;

  let pos = 0;
  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++] || null;

  function parseExpression() {
    let left = parseTerm();
    while (peek()?.type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = consume().value;
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseTerm() {
    let left = parsePower();
    while (
      peek()?.type === "op" &&
      (peek().value === "*" || peek().value === "/" || peek().value === "%")
    ) {
      const op = consume().value;
      const right = parsePower();
      if (op === "*") left *= right;
      else if (op === "/") left /= right;
      else left %= right;
    }
    return left;
  }

  function parsePower() {
    const base = parseUnary();
    if (peek()?.type === "op" && peek().value === "^") {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary() {
    if (peek()?.type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = consume().value;
      const val = parseUnary();
      return op === "-" ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const tok = peek();
    if (!tok) throw new Error("Unexpected end");

    if (tok.type === "num") {
      consume();
      return tok.value;
    }

    if (tok.type === "fn") {
      const fnName = consume().value;
      if (peek()?.type !== "(") throw new Error("Expected '('");
      consume();
      const args = [parseExpression()];
      while (peek()?.type === ",") {
        consume();
        args.push(parseExpression());
      }
      if (peek()?.type !== ")") throw new Error("Expected ')'");
      consume();
      const fn = FUNCTIONS[fnName];
      if (args.length !== fn.length) throw new Error("Invalid arg count");
      return fn(...args);
    }

    if (tok.type === "(") {
      consume();
      const val = parseExpression();
      if (peek()?.type !== ")") throw new Error("Expected ')'");
      consume();
      return val;
    }

    throw new Error("Unexpected token");
  }

  try {
    const value = parseExpression();
    if (pos !== tokens.length || !Number.isFinite(value)) {
      return null;
    }
    return {
      expression: trimmed,
      value,
      formatted: formatCalcNumber(value),
    };
  } catch {
    return null;
  }
}
