import test from "node:test";
import assert from "node:assert/strict";
import { evaluateMathExpression } from "../src/widgets/search/calculator.js";

test("evaluateMathExpression computes basic arithmetic and precedence", () => {
  assert.equal(evaluateMathExpression("12 * 34")?.formatted, "408");
  assert.equal(evaluateMathExpression("(50 + 20) / 2")?.formatted, "35");
  assert.equal(evaluateMathExpression("2 ^ 10")?.formatted, "1024");
  assert.equal(evaluateMathExpression("0.1 + 0.2")?.formatted, "0.3");
  assert.equal(evaluateMathExpression("12 × 3 ÷ 4")?.formatted, "9");
});

test("evaluateMathExpression supports math functions and constants", () => {
  assert.equal(evaluateMathExpression("sqrt(144)")?.formatted, "12");
  assert.equal(evaluateMathExpression("abs(-42)")?.formatted, "42");
  assert.equal(evaluateMathExpression("pow(2, 5)")?.formatted, "32");
  assert.equal(evaluateMathExpression("round(pi * 2)")?.formatted, "6");
});

test("evaluateMathExpression rejects bare numbers, IPs, URLs, and invalid expressions", () => {
  assert.equal(evaluateMathExpression("2026"), null);
  assert.equal(evaluateMathExpression("192.168.1.1"), null);
  assert.equal(evaluateMathExpression("https://example.com/1+2"), null);
  assert.equal(evaluateMathExpression("12 +"), null);
  assert.equal(evaluateMathExpression("1 / 0"), null);
  assert.equal(evaluateMathExpression("hello world"), null);
});
