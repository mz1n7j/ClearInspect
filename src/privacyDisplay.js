/** City and state only. Never returns a street, house number, or ZIP. */
export function formatCityState(r){
  if(!r||typeof r!=="object")return "";
  const city=String(r.city||r.property_city||"").trim();
  const state=String(r.state||r.property_state||"").trim();
  if(city&&state)return `${city}, ${state}`;
  return city||state||"";
}

export function locationGroupKey(r){
  const loc=formatCityState(r);
  if(loc)return loc;
  const d=present(r?.date)||formatWhen(r?.created_at)||present(r?.inspectionYear||r?.inspection_year);
  return d?`Inspected ${d}`:"Date unknown";
}

/** Non-empty display value. Drops blank, "?", and "Unknown". */
export function present(v){
  const s=String(v??"").trim();
  if(!s)return "";
  if(s==="?"||s.toLowerCase()==="unknown")return "";
  return s;
}

export function formatWhen(d){
  if(d==null||d==="")return "";
  const dt=d instanceof Date?d:new Date(d);
  if(isNaN(dt.getTime()))return "";
  return dt.toLocaleDateString("en-US",{year:"numeric",month:"short",day:"numeric"});
}

/** Join present parts with a middot. Empty if every part is missing. */
export function metaLine(...parts){
  return parts.map(p=>present(p)).filter(Boolean).join(" · ");
}

/** Location and date for a report row. Empty when both are missing (hide the element). */
export function locationLine(r, dateVal, fallback){
  const loc=formatCityState(r);
  const date=formatWhen(dateVal!==undefined?dateVal:(r&&(r.created_at||r.date)));
  const left=loc||(fallback||"");
  const yr=date?"":present(r&&(r.inspectionYear||r.inspection_year||r.report_year));
  return metaLine(left, date, yr&&`Inspected ${yr}`);
}

/** Pseudonymous label for a report: its public id ("rpt_..."), shortened. Never a name, company, or license. */
export function reportLabel(r){
  if(!r||typeof r!=="object")return "Report";
  const pub=present(r.public_id||r.publicId||r.report_public_id||"");
  if(/^rpt_[A-Za-z0-9_-]{4,}$/.test(pub))return `Report ${pub.slice(0,12)}`;
  const ref=present(r.report_id||"");
  if(/^rpt_[A-Za-z0-9_-]{4,}$/.test(ref))return `Report ${ref.slice(0,12)}`;
  return "Report";
}
