// Staff-only catalog, review queue, rankings, and disputes.
// Loaded with React.lazy only after a server-verified staff role check
// (POST /api/auth {action:"me"} returning 200 + a staff role). Non-staff
// users never request this chunk. It ships separately so grade / risk /
// fraud labels and score displays stay out of the main bundle.
// Reports are identified only by their public "rpt_..." id.

import { useState, useEffect } from "react";
import { DisputeButton, DisputesQueue } from "./DisputeComponents";
import StaffReviewQueue from "./StaffReviewQueue";
import { formatCityState, reportLabel, present, locationLine } from "./privacyDisplay";

const fmt = d => new Date(d).toLocaleDateString("en-US",{year:"numeric",month:"short",day:"numeric"});

const C = {
  gold:"#C8A84B",base:"#0e0e0e",surface:"#111111",surface2:"#161616",border:"#1e1e1e",border2:"#2a2a2a",
  text:"#e8e8e8",muted:"#888888",dim:"#555555",faint:"#333333",
  green:"#2ecc71",blue:"#3498db",red:"#e74c3c",purple:"#9b59b6",
};
const card = {background:C.surface,border:`1px solid ${C.border}`,borderRadius:12,padding:"20px 22px"};
const cardSm = {background:C.surface,border:`1px solid ${C.border}`,borderRadius:10,padding:"14px 16px"};
const cTitle = {color:C.gold,fontSize:10,letterSpacing:"0.14em",fontFamily:"monospace",textTransform:"uppercase",marginBottom:14};
const inp = {width:"100%",background:"#0a0a0a",border:`1px solid #222`,borderRadius:6,padding:"10px 12px",color:C.text,fontSize:14,outline:"none",boxSizing:"border-box",fontFamily:"inherit"};
const lbl = {display:"block",color:C.dim,fontSize:12,marginBottom:5,letterSpacing:"0.04em"};
const bGold = {display:"inline-flex",alignItems:"center",justifyContent:"center",gap:8,background:C.gold,color:C.base,border:"none",borderRadius:8,padding:"11px 20px",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:"inherit"};
const bOut = {display:"inline-flex",alignItems:"center",justifyContent:"center",gap:8,background:"transparent",color:C.gold,border:`1px solid ${C.gold}`,borderRadius:8,padding:"11px 20px",fontSize:14,fontWeight:600,cursor:"pointer",fontFamily:"inherit"};
const bGhost = {display:"inline-flex",alignItems:"center",justifyContent:"center",gap:6,background:"transparent",color:C.muted,border:`1px solid #2a2a2a`,borderRadius:6,padding:"7px 12px",fontSize:12,fontWeight:500,cursor:"pointer",fontFamily:"inherit"};
const tag = c => ({display:"inline-block",color:c,background:`${c}15`,border:`1px solid ${c}40`,borderRadius:4,fontSize:11,fontFamily:"monospace",fontWeight:700,padding:"2px 10px"});

// Rows from get_reports: public id only, model output under `analysis`
// (some builds `analysis_data`), `review_status` instead of `status`, and a
// date from created_at or published_at.
const rowKey = r => r.public_id || "";
const rowAnalysis = r => (r.analysis&&typeof r.analysis==="object"?r.analysis:(r.analysis_data&&typeof r.analysis_data==="object"?r.analysis_data:{}));
const rowWhen = r => r.created_at||r.published_at||null;
const rowYear = r => r.report_year||r.inspection_year||null;
const inReview = r => r.review_status==="pending";

function Spinner({lg}) {
  return <span style={{width:lg?40:18,height:lg?40:18,border:`${lg?3:2}px solid rgba(200,168,75,0.2)`,borderTopColor:C.gold,borderRadius:"50%",animation:"spin 0.8s linear infinite",display:"inline-block",flexShrink:0,verticalAlign:"middle"}}/>;
}

function BalanceBar({score=50}) {
  const pct = Math.max(0,Math.min(100,score));
  const balanced = pct>=35&&pct<=65;
  const color = balanced?C.green:C.red;
  const lbl2 = balanced?"BALANCED":pct<35?"NEEDS REVIEW (BUYER SIDE)":"NEEDS REVIEW (SELLER SIDE)";
  return (
    <div style={{width:"100%"}}>
      <div style={{position:"relative",height:10,borderRadius:99,background:`linear-gradient(to right,${C.red} 0%,${C.gold} 30%,${C.green} 45%,${C.green} 55%,${C.gold} 70%,${C.red} 100%)`}}>
        <div style={{position:"absolute",top:"50%",left:`${pct}%`,transform:"translate(-50%,-50%)",width:18,height:18,borderRadius:"50%",background:color,border:`2.5px solid ${C.base}`,boxShadow:"0 1px 5px rgba(0,0,0,0.6)",transition:"left 0.7s ease"}}/>
      </div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginTop:9}}>
        <span style={{fontSize:10.5,color:"#8a8a8a",fontFamily:"monospace"}}>{"\u25c4"} Buyer side</span>
        <span style={{...tag(color),fontSize:10}}>{lbl2}</span>
        <span style={{fontSize:10.5,color:"#8a8a8a",fontFamily:"monospace"}}>Seller side {"\u25ba"}</span>
      </div>
    </div>
  );
}

function ScoreBadge({score}) {
  const color = score>=80?C.green:score>=55?C.gold:C.red;
  const l = score>=80?"TRUSTED":score>=55?"REVIEW":"FLAGGED";
  return <span style={{display:"inline-flex",alignItems:"center",gap:6,...tag(color),padding:"5px 12px"}}><span style={{width:7,height:7,borderRadius:"50%",background:color,display:"inline-block"}}/>{l} · {score}/100</span>;
}

function StaffReportsDashboard({session,showToast}) {
  const [reports,setReports]=useState([]);
  const [loading,setLoading]=useState(true);
  const [search,setSearch]=useState("");
  const [filterYear,setFilterYear]=useState("");
  const [filterRisk,setFilterRisk]=useState("");
  const [selected,setSelected]=useState(null);
  const [tileFilter,setTileFilter]=useState(null);

  const currentYear=new Date().getFullYear();
  const years=Array.from({length:6},(_,i)=>currentYear-i);

  const load=async()=>{
    if(!session?.token)return;
    setLoading(true);
    try {
      const res=await fetch("/api/analyze",{
        method:"POST",
        headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.token}`},
        body:JSON.stringify({mode:"get_reports",filterYear:filterYear||undefined}),
      });
      const data=await res.json().catch(()=>({}));
      if(!res.ok){setReports([]);showToast(data.error==="FORBIDDEN"?"Reports are limited to staff accounts.":"Could not load reports","error");return;}
      setReports(Array.isArray(data.reports)?data.reports:[]);
    } catch{showToast("Could not load reports","error");}
    finally{setLoading(false);}
  };

  useEffect(()=>{load();},[]);

  const riskColor=r=>r==="High"?C.red:r==="Moderate"?C.gold:C.green;
  const gradeColor=g=>g==="A"?C.green:g==="B"?C.gold:g==="C"?"#e67e22":C.red;

  const locMatch=(r,q)=>{
    if(!q)return true;
    const loc=formatCityState(r).toLowerCase();
    const when=rowWhen(r);
    const date=when?fmt(when).toLowerCase():"";
    const year=String(rowYear(r)||(when?new Date(when).getFullYear():""));
    return loc.includes(q)||date.includes(q)||year.includes(q);
  };
  const q=(search||"").toLowerCase().trim();
  const searched=q?reports.filter(r=>locMatch(r,q)):reports;
  const displayedReports =
    tileFilter==="high" ? searched.filter(r=>r.fraud_risk==="High")
    : tileFilter==="buyer" ? searched.filter(r=>r.balance_score&&r.balance_score<35)
    : tileFilter==="seller" ? searched.filter(r=>r.balance_score!==undefined&&r.balance_score>65)
    : tileFilter==="analyzing" ? searched.filter(inReview)
    : searched;

  if(selected){
    const a=rowAnalysis(selected);
    return (
      <div style={{maxWidth:960,margin:"0 auto"}}>
        <button onClick={()=>setSelected(null)} style={{background:"none",border:"none",color:C.dim,cursor:"pointer",fontSize:14,marginBottom:20,fontFamily:"inherit"}}>← Back to Reports</button>
        <div style={{...card,marginBottom:14}}>
          <div style={{display:"flex",flexWrap:"wrap",justifyContent:"space-between",gap:14}}>
            <div>
              <h2 style={{fontSize:22,fontWeight:800,color:"#fff",marginBottom:4}}>{reportLabel(selected)}</h2>
              {locationLine(selected,rowWhen(selected),"Location withheld")&&<p style={{color:C.dim,fontSize:12,marginTop:3}}>📍 {locationLine(selected,rowWhen(selected),"Location withheld")}</p>}
            </div>
            <div style={{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:8}}>
              {typeof (a.trustScore??selected.trust_score)==="number"&&<ScoreBadge score={a.trustScore??selected.trust_score}/>}
              {present(a.inspectorGrade||selected.inspector_grade)&&<span style={{fontSize:22,fontFamily:"monospace",fontWeight:800,color:gradeColor(present(a.inspectorGrade||selected.inspector_grade))}}>{present(a.inspectorGrade||selected.inspector_grade)}</span>}
              {present(selected.fraud_risk||a.fraudRisk)&&<span style={{...tag(riskColor(present(selected.fraud_risk||a.fraudRisk))),fontSize:11}}>Review: {present(selected.fraud_risk||a.fraudRisk)}</span>}
            </div>
          </div>
          {a.balanceScore!==undefined&&<div style={{marginTop:14,paddingTop:14,borderTop:`1px solid ${C.border}`}}><BalanceBar score={a.balanceScore}/></div>}
        </div>

        {a.summary&&<div style={{...card,marginBottom:14}}><div style={cTitle}>AI Summary</div><p style={{fontSize:14,color:"#aaa",lineHeight:1.75}}>{a.summary}</p></div>}

        {/* Tiered Findings */}
        {a.dealBreakers?.length>0&&<div style={{...card,marginBottom:14}}>
          <div style={{...cTitle,color:C.red}}>Deal Breakers / Major Concerns</div>
          <p style={{color:"#444",fontSize:11,marginBottom:12}}>Expected findings — not buyer bias indicators</p>
          {a.dealBreakers.map((f,i)=><div key={i} style={{borderLeft:`2px solid ${C.red}`,background:"rgba(231,76,60,0.04)",borderRadius:"0 8px 8px 0",padding:"10px 14px",marginBottom:8}}>
            <p style={{fontSize:14,fontWeight:600,color:"#fff",marginBottom:3}}>{f.item}</p>
            {f.recommendation&&<p style={{fontSize:12,color:C.muted}}>→ {f.recommendation}</p>}
          </div>)}
        </div>}
        {a.notableIssues?.length>0&&<div style={{...card,marginBottom:14}}>
          <div style={{...cTitle,color:C.gold}}>Notable Issues</div>
          {a.notableIssues.map((f,i)=><div key={i} style={{borderLeft:`2px solid ${C.gold}`,background:"rgba(200,168,75,0.04)",borderRadius:"0 8px 8px 0",padding:"10px 14px",marginBottom:8}}>
            <p style={{fontSize:14,color:"#fff",marginBottom:f.recommendation?3:0}}>{f.item}</p>
            {f.recommendation&&<p style={{fontSize:12,color:C.muted}}>→ {f.recommendation}</p>}
          </div>)}
        </div>}
        {a.minorObservations?.length>0&&<div style={{...card,marginBottom:14}}>
          <div style={{...cTitle,color:C.dim}}>Minor Observations</div>
          {a.minorObservations.map((f,i)=><div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10,borderLeft:`2px solid ${f.isCosmeticOverreach?"#e74c3c":"#2a2a2a"}`,background:"#0d0d0d",borderRadius:"0 8px 8px 0",padding:"8px 12px",marginBottom:6}}>
            <p style={{fontSize:13,color:"#777"}}>{f.item}</p>
            {f.isCosmeticOverreach&&<span style={{...tag(C.red),fontSize:10,flexShrink:0}}>Overreach ⚑</span>}
          </div>)}
        </div>}
      </div>
    );
  }

  return (
    <div style={{maxWidth:960,margin:"0 auto"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:20,flexWrap:"wrap",gap:12}}>
        <div>
          <h2 style={{fontSize:24,fontWeight:800,marginBottom:4,letterSpacing:"-0.02em"}}>Reports Dashboard</h2>
          <p style={{color:C.dim,fontSize:14}}>Inspection reports in this catalog, labeled without personal identifiers.</p>
        </div>
        <div style={{...tag(C.green),fontSize:12,padding:"6px 12px"}}>✓ Open Access</div>
      </div>

      {/* Search & Filter */}
      <div style={{...card,marginBottom:20,display:"grid",gridTemplateColumns:"1fr auto auto auto",gap:10,alignItems:"flex-end"}}>
        <div>
          <label style={lbl}>Search</label>
          <input style={inp} placeholder="City, state, or date..." value={search} onChange={e=>setSearch(e.target.value)} onKeyDown={e=>e.key==="Enter"&&load()}/>
        </div>
        <div>
          <label style={lbl}>Year</label>
          <select style={{...inp,width:"auto"}} value={filterYear} onChange={e=>setFilterYear(e.target.value)}>
            <option value="">All years</option>
            {years.map(y=><option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        <div>
          <label style={lbl}>Completeness flags</label>
          <select style={{...inp,width:"auto"}} value={filterRisk} onChange={e=>setFilterRisk(e.target.value)}>
            <option value="">All</option>
            <option value="Low">Low</option>
            <option value="Moderate">Moderate</option>
            <option value="High">High</option>
          </select>
        </div>
        <button onClick={load} style={{...bGold,padding:"10px 18px",fontSize:13}}>Search</button>
      </div>
      {/* Stats row — click a tile to filter, click again to clear */}
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))",gap:10,marginBottom:20}}>
        {[
          {n:reports.length,l:"Total Reports",k:null},
          ...(reports.some(r=>present(r.fraud_risk))?[{n:reports.filter(r=>present(r.fraud_risk)==="High").length,l:"Needs review",c:C.red,k:"high"}]:[]),
          {n:reports.filter(r=>r.balance_score&&r.balance_score<35).length,l:"Needs review (buyer side)",c:C.gold,k:"buyer"},
          {n:reports.filter(r=>r.balance_score!==undefined&&r.balance_score>65).length,l:"Needs review (seller side)",c:C.purple,k:"seller"},
          {n:reports.filter(inReview).length,l:"In review",c:C.blue,k:"analyzing"},
        ].map(s=>{
          const active=tileFilter===s.k;
          const ac=s.c||C.gold;
          const toggle=()=>setTileFilter(tf=>tf===s.k?null:s.k);
          return (
            <div key={s.l} role="button" tabIndex={0}
              onClick={toggle}
              onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();toggle();}}}
              title={s.k?`Show only ${s.l}`:"Show all reports"}
              style={{...cardSm,textAlign:"center",cursor:"pointer",userSelect:"none",transition:"border-color .15s, background .15s",border:`1px solid ${active?ac:C.border}`,background:active?`${ac}1f`:cardSm.background}}
            >
              <div style={{fontSize:22,fontWeight:800,color:ac,fontFamily:"monospace",marginBottom:2}}>{s.n}</div>
              <div style={{fontSize:11,color:active?ac:C.dim,fontWeight:active?700:400}}>{s.l}{active&&s.k?" ✓":""}</div>
            </div>
          );
        })}
      </div>

      {tileFilter&&<div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,fontSize:12,color:C.dim}}>
        <span>Showing {displayedReports.length} of {reports.length} · filtered by <b style={{color:C.text}}>{tileFilter==="high"?"High Risk":tileFilter==="buyer"?"Needs review (buyer side)":tileFilter==="seller"?"Needs review (seller side)":"In review"}</b></span>
        <button onClick={()=>setTileFilter(null)} style={{background:"none",border:`1px solid ${C.border2}`,color:C.muted,fontSize:11,cursor:"pointer",padding:"2px 10px",borderRadius:5,fontFamily:"inherit"}}>Clear ✕</button>
      </div>}

      {/* Reports table */}
      {loading?(
        <div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/><p style={{color:C.dim,marginTop:16,fontSize:14}}>Loading reports...</p></div>
      ):reports.length===0?(
        <div style={{textAlign:"center",padding:"60px 0",border:`1px dashed ${C.border}`,borderRadius:12}}>
          <div style={{fontSize:48,marginBottom:14}}>📋</div>
          <p style={{color:C.dim}}>No reports found.</p>
        </div>
      ):displayedReports.length===0?(
        <div style={{textAlign:"center",padding:"60px 0",border:`1px dashed ${C.border}`,borderRadius:12}}>
          <div style={{fontSize:48,marginBottom:14}}>🔍</div>
          <p style={{color:C.dim,marginBottom:14}}>No reports match this filter.</p>
          <button onClick={()=>setTileFilter(null)} style={bOut}>Clear filter</button>
        </div>
      ):(
        <div style={{display:"flex",flexDirection:"column",gap:10}}>
          {displayedReports.map(r=>{
            const a=rowAnalysis(r);
            return (
              <div key={rowKey(r)} style={{...card,cursor:"pointer"}} onClick={()=>setSelected(r)}>
                <div style={{display:"flex",flexWrap:"wrap",justifyContent:"space-between",alignItems:"flex-start",gap:10}}>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:4}}>
                      <span style={{fontWeight:700,fontSize:15,color:"#fff",overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{reportLabel(r)}</span>
                      {rowYear(r)&&<span style={{...tag(C.blue),fontSize:10}}>{rowYear(r)}</span>}
                    </div>
                    {locationLine(r,rowWhen(r),"Location withheld")&&<div style={{color:C.dim,fontSize:12}}>📍 {locationLine(r,rowWhen(r),"Location withheld")}</div>}
                  </div>
                  <div style={{display:"flex",alignItems:"center",gap:8,flexWrap:"wrap"}}>
                    {typeof r.trust_score==="number"&&<ScoreBadge score={r.trust_score}/>}
                    {present(r.fraud_risk)&&<span style={tag(riskColor(present(r.fraud_risk)))}>Review: {present(r.fraud_risk)}</span>}
                    {present(r.inspector_grade)&&<span style={{fontSize:16,fontFamily:"monospace",fontWeight:800,color:gradeColor(present(r.inspector_grade))}}>{present(r.inspector_grade)}</span>}
                    <span style={{color:r.review_status==="pending"?C.gold:r.review_status==="rejected"?C.red:C.green,fontSize:11,fontFamily:"monospace"}}>{r.review_status==="pending"?"⋯ In review":r.review_status==="rejected"?"✕ Rejected":"✓ Reviewed"}</span>
                  </div>
                </div>
                {r.balance_score!==undefined&&<div style={{marginTop:10}}><BalanceBar score={r.balance_score}/></div>}
                {a.summary&&<p style={{color:"#666",fontSize:12,marginTop:10,lineHeight:1.6,display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical",overflow:"hidden"}}>{a.summary}</p>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── YEARLY RANKINGS ──────────────────────────────────────────
function isInspectorPublicId(v) {
  return typeof v === "string" && /^insp_[A-Za-z0-9_-]{22}$/.test(v);
}

function staffAnalysis(r) {
  return rowAnalysis(r);
}

function staffTrust(r) {
  const a = staffAnalysis(r);
  if (typeof a.trustScore === "number") return a.trustScore;
  if (typeof r.trust_score === "number") return r.trust_score;
  return null;
}

function staffBalance(r) {
  const a = staffAnalysis(r);
  if (typeof a.balanceScore === "number") return a.balanceScore;
  if (typeof r.balance_score === "number") return r.balance_score;
  return null;
}

function staffWhen(r) {
  return r.created_at || r.published_at || r.createdAt || null;
}

function isRankable(r) {
  if (r.status === "archived" || r.archived_at) return false;
  const rs = String(r.review_status || r.reviewStatus || "").toLowerCase();
  if (rs === "pending" || rs === "rejected") return false;
  return isInspectorPublicId(r.inspector_public_id) && typeof staffTrust(r) === "number";
}

function inspectorLabel(id) {
  const s = String(id || "");
  return s ? `Inspector ${s.slice(0, 13)}` : "Inspector";
}

function YearlyRankings({session, onRefresh}) {
  const [rows,setRows]=useState([]);
  const [loading,setLoading]=useState(true);

  const load=async()=>{
    if(!session?.token)return;
    setLoading(true);
    try {
      const res=await fetch("/api/analyze",{
        method:"POST",
        headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.token}`},
        body:JSON.stringify({mode:"get_reports"}),
      });
      const data=await res.json().catch(()=>({}));
      if(!res.ok){setRows([]);return;}
      // Use the raw staff row: scores and inspector_public_id never pass through
      // the main-bundle normalizer, which strips them for non-staff views.
      setRows(Array.isArray(data.reports)?data.reports:[]);
    } catch{setRows([]);}
    finally{setLoading(false);}
  };

  useEffect(()=>{load();},[]);

  const refresh=()=>{load();onRefresh&&onRefresh();};

  const all = rows;
  const completed = all.filter(isRankable);

  const aggregate = (list) => {
    const map = {};
    for (const r of list) {
      const key = r.inspector_public_id;
      const t = staffTrust(r);
      const b = staffBalance(r);
      const a = staffAnalysis(r);
      if (!map[key]) map[key] = { id: key, name: inspectorLabel(key), count: 0, sumT: 0, sumB: 0, bCount: 0, major: 0, minor: 0 };
      const m = map[key];
      m.count++; m.sumT += t;
      if (typeof b === "number") { m.sumB += b; m.bCount++; }
      m.major += ((a.dealBreakers?.length) || 0) + ((a.notableIssues?.length) || 0);
      m.minor += (a.minorObservations?.length) || 0;
    }
    return Object.values(map).map(m => ({
      ...m,
      avgTrust: Math.round(m.sumT / m.count),
      avgBalance: m.bCount ? Math.round(m.sumB / m.bCount) : null,
    })).sort((a, b) => b.avgTrust - a.avgTrust || b.count - a.count);
  };

  const gradeFromTrust = (t) => t >= 88 ? "A" : t >= 72 ? "B" : t >= 50 ? "C" : "F";
  const gradeColor = g => g === "A" ? C.green : g === "B" ? C.gold : g === "C" ? "#e67e22" : C.red;
  const medal = (rank) => rank === 1 ? "🥇" : rank === 2 ? "🥈" : rank === 3 ? "🥉" : "";

  const ranked = aggregate(completed);
  const n = ranked.length;

  const now = new Date();
  const thisMonth = completed.filter(r => { const d = staffWhen(r) ? new Date(staffWhen(r)) : null; return d && !isNaN(d) && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear(); });
  const motm = aggregate(thisMonth)[0] || null;
  const monthName = now.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  return (
    <div style={{maxWidth:960,margin:"0 auto"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:20,flexWrap:"wrap",gap:12}}>
        <div>
          <h2 style={{fontSize:24,fontWeight:800,marginBottom:4,letterSpacing:"-0.02em"}}>Internal review</h2>
          <p style={{color:C.dim,fontSize:14}}>Grouped by inspector identifier, never by name. Updates as reviews are approved.</p>
        </div>
        <button onClick={refresh} style={bGhost}>↻ Refresh</button>
      </div>

      {loading?(
        <div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/><p style={{color:C.dim,marginTop:16,fontSize:14}}>Loading internal review...</p></div>
      ):(<>
      <div style={{...card,marginBottom:20,borderColor:`${C.gold}55`,background:"linear-gradient(135deg,rgba(200,168,75,0.10),rgba(200,168,75,0.02))"}}>
        <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}>
          <span style={{fontSize:18}}>🏆</span>
          <span style={{fontSize:12,fontWeight:700,letterSpacing:"0.5px",textTransform:"uppercase",color:C.gold}}>Internal review · {monthName}</span>
        </div>
        {motm?(
          <div style={{display:"flex",alignItems:"center",gap:16,flexWrap:"wrap"}}>
            <div style={{flex:1,minWidth:0}}>
              <div style={{fontSize:22,fontWeight:800,color:"#fff",marginBottom:2}}>{motm.name}</div>
              <div style={{color:C.dim,fontSize:13}}>{motm.count} inspection{motm.count!==1?"s":""} this month</div>
            </div>
            <div style={{display:"flex",gap:18,alignItems:"center"}}>
              <div style={{textAlign:"center"}}><div style={{fontSize:26,fontWeight:800,color:C.gold,fontFamily:"monospace"}}>{motm.avgTrust}</div><div style={{fontSize:10,color:C.dim}}>Avg Trust</div></div>
              <div style={{textAlign:"center"}}><div style={{fontSize:26,fontWeight:800,color:gradeColor(gradeFromTrust(motm.avgTrust)),fontFamily:"monospace"}}>{gradeFromTrust(motm.avgTrust)}</div><div style={{fontSize:10,color:C.dim}}>Review level</div></div>
            </div>
          </div>
        ):(
          <p style={{color:C.dim,fontSize:13}}>No reviewed inspections with an inspector identifier this month.</p>
        )}
      </div>

      {n===0?(
        <div style={{textAlign:"center",padding:"60px 0",border:`1px dashed ${C.border}`,borderRadius:12}}>
          <div style={{fontSize:48,marginBottom:14}}>📊</div>
          <p style={{color:C.dim,marginBottom:6}}>No inspectors to show yet.</p>
          <p style={{color:"#444",fontSize:13}}>Results appear once approved reports include an inspector identifier.</p>
        </div>
      ):(
        <>
          <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(140px,1fr))",gap:10,marginBottom:20}}>
            {[
              {n:n,l:"Inspectors Reviewed"},
              {n:completed.length,l:"Total Inspections"},
              {n:ranked[0]?.name||"—",l:"Top Inspector",c:C.gold},
              {n:ranked[0]?.avgTrust||"—",l:"Top Score",c:C.green},
            ].map(s=>(
              <div key={s.l} style={{...cardSm,textAlign:"center"}}>
                <div style={{fontSize:20,fontWeight:800,color:s.c||C.gold,fontFamily:"monospace",marginBottom:2}}>{s.n}</div>
                <div style={{fontSize:11,color:C.dim}}>{s.l}</div>
              </div>
            ))}
          </div>
          <div style={{display:"flex",flexDirection:"column",gap:10}}>
            {ranked.map((d,i)=>{
              const rank=i+1;
              const percentile=n>1?Math.round(((n-rank)/(n-1))*100):100;
              const grade=gradeFromTrust(d.avgTrust);
              return (
              <div key={d.id} style={{...card,borderColor:rank<=3?`${C.gold}40`:C.border}}>
                <div style={{display:"flex",alignItems:"center",gap:14,flexWrap:"wrap"}}>
                  <div style={{fontSize:28,fontFamily:"monospace",fontWeight:800,color:rank<=3?C.gold:C.dim,minWidth:40}}>
                    {medal(rank)||`#${rank}`}
                  </div>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontWeight:700,fontSize:16,color:"#fff",marginBottom:2,fontFamily:"monospace"}}>{d.name}</div>
                    <div style={{color:C.dim,fontSize:12}}>{d.count} inspection{d.count!==1?"s":""}</div>
                  </div>
                  <div style={{display:"flex",gap:10,alignItems:"center",flexWrap:"wrap"}}>
                    <div style={{textAlign:"center"}}>
                      <div style={{fontSize:20,fontWeight:800,color:C.gold,fontFamily:"monospace"}}>{d.avgTrust}</div>
                      <div style={{fontSize:10,color:C.dim}}>Trust Score</div>
                    </div>
                    <div style={{textAlign:"center"}}>
                      <div style={{fontSize:20,fontWeight:800,color:gradeColor(grade),fontFamily:"monospace"}}>{grade}</div>
                      <div style={{fontSize:10,color:C.dim}}>Review level</div>
                    </div>
                    <div style={{textAlign:"center"}}>
                      <div style={{fontSize:16,fontWeight:700,color:C.green,fontFamily:"monospace"}}>{percentile}th</div>
                      <div style={{fontSize:10,color:C.dim}}>Percentile</div>
                    </div>
                  </div>
                </div>
                <div style={{marginTop:12,paddingTop:12,borderTop:`1px solid ${C.border}`,display:"grid",gridTemplateColumns:"1fr 1fr 1fr",gap:10}}>
                  <div style={{textAlign:"center"}}>
                    <div style={{fontSize:13,color:C.gold,fontFamily:"monospace",fontWeight:700}}>{d.avgBalance??"—"}</div>
                    <div style={{fontSize:10,color:C.dim}}>Balance Score</div>
                  </div>
                  <div style={{textAlign:"center"}}>
                    <div style={{fontSize:13,color:C.red,fontFamily:"monospace",fontWeight:700}}>{d.major}</div>
                    <div style={{fontSize:10,color:C.dim}}>Major Findings</div>
                  </div>
                  <div style={{textAlign:"center"}}>
                    <div style={{fontSize:13,color:C.muted,fontFamily:"monospace",fontWeight:700}}>{d.minor}</div>
                    <div style={{fontSize:10,color:C.dim}}>Minor Obs.</div>
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        </>
      )}
      </>)}
    </div>
  );
}


export default function StaffViews({view,session,showToast,reports,onRefresh,onChanged}){
  if(view==="reports")return <StaffReportsDashboard session={session} showToast={showToast}/>;
  if(view==="rankings")return <YearlyRankings session={session} onRefresh={onRefresh}/>;
  if(view==="review")return <StaffReviewQueue session={session} showToast={showToast} onChanged={onChanged}/>;
  if(view==="disputes")return <DisputesQueue session={session} showToast={showToast} onChanged={onChanged}/>;
  return null;
}

export { DisputeButton, DisputesQueue, StaffReportsDashboard, YearlyRankings };
