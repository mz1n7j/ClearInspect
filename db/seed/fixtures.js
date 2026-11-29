// 100% synthetic dev/test data. No real people, companies, licenses or addresses.
// Markers: emails end in @example.test (reserved TLD), licenses start with SEED-, addresses use "Example St"/"Testville".
const ROLES = ["buyer", "seller", "realtor", "inspector", "admin", "dispute_analyst"];

const users = ROLES.map((role) => ({
  email: `${role.replace("_", ".")}.test@example.test`,
  name: `Test ${role.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ")}`,
  role,
  license_number: role === "realtor" || role === "inspector" ? `SEED-${role.slice(0, 3).toUpperCase()}-0001` : null,
}));

const inspectors = ["A", "B", "C", "D"].map((L, i) => ({
  name: `Sample Inspector ${L}`,
  company_name: `Sample Inspections ${L} LLC`,
  license_no: `SEED-INSP-000${i + 1}`,
  city: "Testville", state: "TX",
  phone: null, email: `inspector.${L.toLowerCase()}@example.test`, bio: "Synthetic profile for development only.",
  verified: true, active: true,
  avg_trust_score: [91, 64, 37, 83][i], avg_balance_score: [50, 27, 84, 57][i],
  avg_completeness_score: [90, 60, 35, 80][i], avg_objectivity_score: [88, 55, 40, 78][i],
  avg_grade: ["A", "C", "F", "B"][i], report_count: 1,
}));

const analysis = (i) => ({
  trustScore: inspectors[i].avg_trust_score, balanceScore: inspectors[i].avg_balance_score, inspectorGrade: inspectors[i].avg_grade,
  fraudRisk: ["Low", "Moderate", "High", "Low"][i], completenessScore: inspectors[i].avg_completeness_score,
  technicalScore: 70, objectivityScore: inspectors[i].avg_objectivity_score,
  summary: "Synthetic summary: findings are proportionate to the age of the home.",
  dealBreakers: [], notableIssues: [{ item: "Synthetic example finding", severity: "moderate", recommendation: "Monitor." }],
  minorObservations: [], strengths: ["Synthetic strength"], concerns: ["Synthetic concern"], biasIndicators: [], redFlags: [],
  recommendation: "Synthetic recommendation.",
});

const reports = inspectors.map((ins, i) => ({
  inspector_name: ins.name, company_name: ins.company_name, license_no: ins.license_no,
  property_address: `${100 + i} Example St, Testville, TX 00000`,
  inspection_date: `2026-0${i + 1}-15`, status: "complete", report_year: 2026,
  buyer_email: null, seller_email: null, realtor_email: null, report_photos: [],
  report_text_excerpt: "Synthetic report excerpt.",
  trust_score: ins.avg_trust_score, balance_score: ins.avg_balance_score, completeness_score: ins.avg_completeness_score,
  technical_score: 70, objectivity_score: ins.avg_objectivity_score, inspector_grade: ins.avg_grade,
  fraud_risk: analysis(i).fraudRisk, analysis_data: analysis(i),
}));

module.exports = { ROLES, users, inspectors, reports };
