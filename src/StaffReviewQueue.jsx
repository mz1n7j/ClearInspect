// Staff-only human review queue for newly submitted reports.
// Loaded inside the lazy staff chunk (src/staffViews.jsx) after the server
// says the signed-in user is staff, and rendered only for admins because
// api/analyze.js review_queue / review_approve / review_reject answer 403
// to every other role.
//
// Everything shown here comes straight from the API response, which has
// already been redacted server-side. Nothing is rendered as HTML.

import { useState, useEffect, useCallback } from "react";
import { reportLabel, present } from "./privacyDisplay";
import { normalizeQueueItem, canApprove, reviewErrorMessage } from "./staffReviewData.mjs";

const C = {
  gold:"#C8A84B",base:"#0e0e0e",surface:"#111111",border:"#1e1e1e",border2:"#2a2a2a",
  text:"#e8e8e8",muted:"#888888",dim:"#555555",faint:"#333333",
  green:"#2ecc71",blue:"#3498db",red:"#e74c3c",
};
const card = {background:C.surface,border:`1px solid ${C.border}`,borderRadius:12,padding:"20px 22px"};
const cTitle = {color:C.gold,fontSize:10,letterSpacing:"0.14em",fontFamily:"monospace",textTransform:"uppercase",marginBottom:10};
const bGold = {display:"inline-flex",alignItems:"center",justifyContent:"center",gap:8,background:C.gold,color:C.base,border:"none",borderRadius:8,padding:"10px 18px",fontSize:14,fontWeight:700,cursor:"pointer",fontFamily:"inherit"};
const bGrn = {...bGold,background:C.green};
const bRed = {...bGold,background:C.red,color:"#fff"};
const bGhost = {display:"inline-flex",alignItems:"center",justifyContent:"center",gap:6,background:"transparent",color:C.muted,border:"1px solid #2a2a2a",borderRadius:6,padding:"7px 12px",fontSize:12,fontWeight:500,cursor:"pointer",fontFamily:"inherit"};
const tag = c => ({display:"inline-block",color:c,background:`${c}15`,border:`1px solid ${c}40`,borderRadius:4,fontSize:11,fontFamily:"monospace",fontWeight:700,padding:"2px 10px"});

function Spinner({lg}) {
  return <span style={{width:lg?40:16,height:lg?40:16,border:`${lg?3:2}px solid rgba(200,168,75,0.2)`,borderTopColor:C.gold,borderRadius:"50%",animation:"spin 0.8s linear infinite",display:"inline-block",flexShrink:0,verticalAlign:"middle"}}/>;
}

const text = v => (typeof v === "string" ? v : v == null ? "" : typeof v === "number" ? String(v) : "");
const list = v => (Array.isArray(v) ? v : []);

function Findings({title,color,items}) {
  const rows = list(items);
  if (!rows.length) return null;
  return (
    <div style={{marginBottom:14}}>
      <div style={{...cTitle,color,marginBottom:8}}>{title} ({rows.length})</div>
      {rows.map((f,i)=>{
        const o = f && typeof f === "object" ? f : {item:f};
        return (
          <div key={i} style={{borderLeft:`2px solid ${color}`,background:"#0d0d0d",borderRadius:"0 8px 8px 0",padding:"8px 12px",marginBottom:6}}>
            <p style={{fontSize:13,color:"#ddd"}}>{text(o.item)}{present(o.severity)?<span style={{color:C.dim}}> · {text(o.severity)}</span>:null}</p>
            {text(o.recommendation)&&<p style={{fontSize:12,color:C.muted,marginTop:3}}>→ {text(o.recommendation)}</p>}
          </div>
        );
      })}
    </div>
  );
}

function Bullets({title,color,items}) {
  const rows = list(items).map(text).filter(Boolean);
  if (!rows.length) return null;
  return (
    <div style={{marginBottom:14}}>
      <div style={{...cTitle,color,marginBottom:8}}>{title}</div>
      {rows.map((s,i)=><p key={i} style={{fontSize:13,color:"#aaa",marginBottom:4}}>• {s}</p>)}
    </div>
  );
}

const SCORES = [["trustScore","Trust"],["balanceScore","Balance"],["completenessScore","Completeness"],["technicalScore","Technical"],["objectivityScore","Objectivity"]];

function AnalysisPreview({a}) {
  if (!a) return <p style={{color:C.dim,fontSize:13}}>No analysis could be read for this report.</p>;
  const scores = SCORES.filter(([k])=>typeof a[k]==="number");
  const emails = [["emailBuyer","Buyer email text"],["emailSeller","Seller email text"],["emailRealtor","Realtor email text"]].filter(([k])=>text(a[k]));
  return (
    <div>
      {scores.length>0&&<div style={{display:"flex",gap:14,flexWrap:"wrap",marginBottom:14}}>
        {scores.map(([k,l])=><div key={k} style={{textAlign:"center"}}><div style={{fontSize:18,fontWeight:800,color:C.gold,fontFamily:"monospace"}}>{a[k]}</div><div style={{fontSize:10,color:C.dim}}>{l}</div></div>)}
      </div>}
      {text(a.summary)&&<div style={{marginBottom:14}}><div style={cTitle}>Summary</div><p style={{fontSize:13,color:"#aaa",lineHeight:1.7,whiteSpace:"pre-wrap"}}>{text(a.summary)}</p></div>}
      {text(a.homeAgeContext)&&<p style={{fontSize:12,color:"#7fb3d3",marginBottom:14}}>{text(a.homeAgeContext)}</p>}
      <Findings title="Deal breakers" color={C.red} items={a.dealBreakers}/>
      <Findings title="Notable issues" color={C.gold} items={a.notableIssues}/>
      <Findings title="Minor observations" color={C.dim} items={a.minorObservations}/>
      <Bullets title="Strengths" color={C.green} items={a.strengths}/>
      <Bullets title="Concerns" color={C.red} items={a.concerns}/>
      {text(a.recommendation)&&<div style={{marginBottom:14}}><div style={cTitle}>Recommendation</div><p style={{fontSize:13,color:"#bbb",lineHeight:1.6}}>{text(a.recommendation)}</p></div>}
      {emails.map(([k,l])=>(
        <details key={k} style={{marginBottom:8}}>
          <summary style={{cursor:"pointer",color:C.muted,fontSize:12}}>{l}</summary>
          <p style={{fontSize:12,color:"#999",lineHeight:1.6,whiteSpace:"pre-wrap",marginTop:6}}>{text(a[k])}</p>
        </details>
      ))}
    </div>
  );
}

export default function StaffReviewQueue({session,showToast,onChanged}) {
  const [items,setItems]=useState([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const [open,setOpen]=useState(null);
  const [confirm,setConfirm]=useState(null); // {id, action}
  const [busy,setBusy]=useState(null);

  const call=useCallback(async(body)=>{
    const res=await fetch("/api/analyze",{
      method:"POST",
      headers:{"Content-Type":"application/json","Authorization":`Bearer ${session?.token}`},
      body:JSON.stringify(body),
    });
    const data=await res.json().catch(()=>({}));
    return {res,data};
  },[session?.token]);

  const load=useCallback(async()=>{
    if(!session?.token)return;
    setLoading(true);setError("");
    try{
      const {res,data}=await call({mode:"review_queue"});
      if(!res.ok){setItems([]);setError(reviewErrorMessage(res.status,data));return;}
      setItems(list(data.items).map(normalizeQueueItem).filter(Boolean));
    }catch{setItems([]);setError("Network error loading the review queue.");}
    finally{setLoading(false);}
  },[session?.token,call]);

  useEffect(()=>{load();},[load]);

  const act=async(q,action)=>{
    setBusy(q.publicId);
    try{
      const {res,data}=await call({mode:action==="approve"?"review_approve":"review_reject",reportId:q.publicId});
      if(!res.ok){
        showToast&&showToast(reviewErrorMessage(res.status,data),"error");
        if(res.status===409||res.status===404)await load();
        return;
      }
      showToast&&showToast(action==="approve"?"Approved and published to the submitter.":"Rejected. Stored analysis discarded.");
      setItems(xs=>xs.filter(x=>x.publicId!==q.publicId));
      setOpen(null);
      onChanged&&onChanged();
    }catch{showToast&&showToast("Network error.","error");}
    finally{setBusy(null);setConfirm(null);}
  };

  return (
    <div style={{maxWidth:960,margin:"0 auto"}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:18,flexWrap:"wrap",gap:12}}>
        <div>
          <h2 style={{fontSize:24,fontWeight:800,letterSpacing:"-0.02em",marginBottom:4}}>Review Queue</h2>
          <p style={{color:C.dim,fontSize:14,maxWidth:620,lineHeight:1.6}}>New submissions wait here. The submitter sees no analysis until you approve it. Approving runs the server PII check; anything it flags cannot be published.</p>
          <p style={{color:C.dim,fontSize:14,maxWidth:620,lineHeight:1.6}}>Before approving, check the free text (summary, concerns, recommendation, findings and the party email drafts) for numeric scores (for example "82/100") or letter results (A/B/C/F). These are staff-only; reject or correct any analysis that states them in text.</p>
        </div>
        <button onClick={load} style={bGhost}>↻ Refresh</button>
      </div>

      {loading?(
        <div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/><p style={{color:C.dim,marginTop:16,fontSize:14}}>Loading queue…</p></div>
      ):error?(
        <div style={{...card,textAlign:"center",color:C.red,fontSize:14}}>{error}</div>
      ):items.length===0?(
        <div style={{textAlign:"center",padding:"60px 0",border:`1px dashed ${C.border}`,borderRadius:12}}>
          <div style={{fontSize:44,marginBottom:12}}>✅</div>
          <p style={{color:C.dim}}>Nothing waiting for review.</p>
        </div>
      ):(
        <div style={{display:"flex",flexDirection:"column",gap:12}}>
          {items.map(q=>{
            const isOpen=open===q.publicId;
            const ok=canApprove(q);
            const meta=[q.state,q.inspectionYear?`inspected ${q.inspectionYear}`:"",q.yearBuiltDecade?`built ${q.yearBuiltDecade}`:"",q.propertyType].map(present).filter(Boolean).join(" · ");
            const working=busy===q.publicId;
            const asking=confirm&&confirm.id===q.publicId?confirm.action:null;
            return (
              <div key={q.publicId} style={card}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:12,flexWrap:"wrap"}}>
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontWeight:700,fontSize:15,color:"#fff",marginBottom:3}}>{reportLabel({public_id:q.publicId})}</div>
                    {meta&&<div style={{color:C.dim,fontSize:12}}>{meta}</div>}
                  </div>
                  <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
                    {!q.decryptOk&&<span style={tag(C.red)}>Could not read analysis</span>}
                    {q.decryptOk&&q.gateFindings.length>0&&<span style={tag(C.red)}>PII check: {q.gateFindings.length} finding{q.gateFindings.length===1?"":"s"}</span>}
                    {ok&&<span style={tag(C.green)}>PII check clear</span>}
                    <button onClick={()=>setOpen(isOpen?null:q.publicId)} style={bGhost}>{isOpen?"Hide":"Read analysis"}</button>
                  </div>
                </div>

                {isOpen&&<div style={{marginTop:16,paddingTop:16,borderTop:`1px solid ${C.border}`}}>
                  {q.gateFindings.length>0&&<div style={{background:"rgba(231,76,60,0.06)",border:`1px solid ${C.red}55`,borderRadius:8,padding:"10px 14px",marginBottom:14}}>
                    <div style={{...cTitle,color:C.red,marginBottom:6}}>PII check findings (approval is blocked)</div>
                    {q.gateFindings.map((f,i)=><p key={i} style={{fontSize:12,color:"#e0a0a0",fontFamily:"monospace"}}>{f.type||"finding"} · {f.path||"(unknown path)"}</p>)}
                  </div>}
                  <AnalysisPreview a={q.analysis}/>
                </div>}

                <div style={{marginTop:14,paddingTop:14,borderTop:`1px solid ${C.border}`,display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
                  {asking?(
                    <>
                      <span style={{fontSize:13,color:asking==="approve"?C.green:C.red}}>{asking==="approve"?"Publish this analysis to the submitter?":"Reject and permanently discard the stored analysis?"}</span>
                      <button disabled={working} onClick={()=>act(q,asking)} style={{...(asking==="approve"?bGrn:bRed),opacity:working?0.6:1}}>{working?<><Spinner/> Working…</>:"Yes, confirm"}</button>
                      <button disabled={working} onClick={()=>setConfirm(null)} style={bGhost}>Cancel</button>
                    </>
                  ):(
                    <>
                      <button disabled={!ok||working} title={ok?"Approve and publish":"Approval needs a readable analysis with a clear PII check"} onClick={()=>setConfirm({id:q.publicId,action:"approve"})} style={{...bGrn,opacity:ok?1:0.4,cursor:ok?"pointer":"not-allowed"}}>✓ Approve</button>
                      <button disabled={working} onClick={()=>setConfirm({id:q.publicId,action:"reject"})} style={bRed}>✕ Reject</button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
