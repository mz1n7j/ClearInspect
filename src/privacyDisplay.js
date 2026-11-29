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
  const d=present(r?.date)||formatWhen(r?.created_at);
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
  return metaLine(left, date);
}

/** Pseudonymous public label. Never a personal name, company, or license. */
export function reportLabel(r){
  if(!r||typeof r!=="object")return "Report";
  const pub=present(r.public_id||r.inspector_public_id||r.inspectorPublicId||r.publicId||"");
  if(pub)return `Inspector ${pub}`;
  const id=r.id||r.report_id||"";
  if(id){
    const s=String(id);
    return `Report ${s.slice(0,8)}`;
  }
  return "Report";
}
