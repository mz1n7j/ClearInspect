const test = require("node:test");
const assert = require("node:assert");
const { toPublicAnalysis, scrubScoreText, stripScoreFields, isScoreKey } = require("../server/privacy/allowlist");
const { toReportView } = require("../server/privacy/views");

test("M1: score / grade statements are scrubbed from non-staff free text; staff keep them", () => {
  const a = {
    summary: "Roof wear is consistent with age. Trust score 82 overall.",
    recommendation: "Proceed, the report scored 71/100.",
    concerns: ["Inspector earned a grade B here.", "Alarmist wording about gutters."],
    strengths: ["Clear photos."],
    notableIssues: [{ item: "Gutters", severity: "moderate", recommendation: "Clean them. Graded: C." }],
    trustScore: 82, inspectorGrade: "B",
  };
  const out = toPublicAnalysis(a);
  const s = JSON.stringify(out);
  assert.ok(!/score|grade/i.test(s), s);
  assert.match(out.summary, /Roof wear is consistent with age\./);
  assert.deepStrictEqual(out.concerns, ["Alarmist wording about gutters."]);
  const staff = toPublicAnalysis(a, { staff: true });
  assert.match(staff.summary, /Trust score 82/);
  assert.strictEqual(staff.inspectorGrade, "B");
});

test("M1: scrub handles fullwidth and zero-width spellings and leaves ordinary prose alone", () => {
  assert.strictEqual(scrubScoreText("\uFF53\uFF43\uFF4F\uFF52\uFF45 \uFF19\uFF10. Fine."), "Fine.");
  assert.strictEqual(scrubScoreText("Tru\u200Bst score: 90. Roof ok."), "Roof ok.");
  assert.strictEqual(scrubScoreText("Rated 85 out of 100. Good detail."), "Good detail.");
  for (const t of ["Home built 1998, 3 bedrooms.", "Grade school nearby.", "Score the deal fairly."]) assert.strictEqual(scrubScoreText(t), t);
});

test("M1: owner and invited share views carry no score / grade text", () => {
  const row = { id: "r1", public_id: "rpt_x", review_status: "approved", status: "complete",
    analysis_data: { summary: "Balanced report. Overall score 77.", concerns: ["B grade for padding."] } };
  for (const ctx of [{ isOwner: true }, { invited: true }]) {
    const v = toReportView(row, ctx);
    assert.ok(v, "view returned");
    assert.ok(!/score|grade/i.test(JSON.stringify(v.analysis || v.analysis_data || v)), JSON.stringify(v));
  }
});

test("M1: analysis prompt bans scores and grades in free text", () => {
  const p = require("../server/prompts/analysis-system.js");
  assert.match(p, /NO SCORES OR GRADES IN FREE TEXT/);
});

test("stripScoreFields drops subtrees past depth 20 and matches keys Unicode-aware", () => {
  let root = {}; let c = root;
  for (let i = 0; i < 25; i++) { c.n = {}; c = c.n; }
  c.trust_score = 5; c.keep = 1;
  stripScoreFields(root);
  assert.ok(!JSON.stringify(root).includes("trust_score"));
  assert.ok(!JSON.stringify(root).includes("keep"), "deep subtree dropped, not passed through");
  assert.ok(isScoreKey("\uFF34RUST_\uFF33CORE"));
  assert.ok(isScoreKey("TrustScore"));
  const o = stripScoreFields({ "\uFF34rustScore": 1, summary: "x" });
  assert.deepStrictEqual(o, { summary: "x" });
});
