[... earlier output omitted: 1603 lines, 115742 characters dropped from the start ...]
        </div>

        <div style={{...card,marginBottom:24,borderColor:"rgba(200,168,75,0.25)",background:"rgba(200,168,75,0.02)"}}>
          <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}><div style={pill}>Feature</div><div style={{...cTitle,marginBottom:0}}>Report Completeness</div></div>
          <h3 style={{fontSize:"clamp(15px,2.5vw,18px)",fontWeight:700,color:"#fff",marginBottom:10}}>See whether a report addressed the standard sections of an inspection.</h3>
          <p style={{fontSize:13,color:"#666",lineHeight:1.7,marginBottom:0}}>Inspector Trust produces report-level summaries and completeness flags — for example, whether a particular system or section was addressed. These describe the content of a submitted document. They are not ratings of any inspector.</p>
        </div>

        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(130px,1fr))",gap:10,marginBottom:32}}>
          {(PAYMENTS_ENABLED?[{n:"$5/yr",l:"buyers & sellers"},{n:"Free",l:"realtors & inspectors · thru 2026"}]:[{n:"Private",l:"no personal data shown"},{n:"Free",l:"during early access"},{n:"Anonymized",l:"community data"}]).map(s=>(
            <div key={s.l} style={{...cardSm,textAlign:"center"}}><div style={{fontSize:"clamp(18px,3vw,24px)",fontWeight:800,color:C.gold,fontFamily:"monospace",marginBottom:3}}>{s.n}</div><div style={{fontSize:11,color:C.dim}}>{s.l}</div></div>
          ))}
        </div>

        <h2 style={{fontSize:"clamp(18px,3vw,22px)",fontWeight:700,letterSpacing:"-0.02em",marginBottom:6}}>{PAYMENTS_ENABLED?"Simple Pricing":"Free during early access"}</h2>
        <p style={{color:C.dim,fontSize:14,marginBottom:18}}>{PAYMENTS_ENABLED?"For buyers, sellers, realtors, and inspectors.":"All roles are free while we build the community and collect anonymized inspection data. Pricing will return once there are enough inspections."}</p>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:14,marginBottom:40}}>
                    {(PAYMENTS_ENABLED?[
            {title:"Buyer / Seller",price:"$5/yr",color:C.green,features:["Browse all inspection reports","See report completeness flags","Search by city, region, or ZIP3","$5 per year"],btn:"green",lbl:"Sign Up →"},
            {title:"Realtor",price:"Free",sub:"through 2026 · then $5/mo or $50/yr",color:C.gold,features:["Upload & analyze inspection reports","Full AI performance reviews","Completeness flags on every report","Free for the rest of 2026"],btn:"gold",lbl:"Sign Up →"},
            {title:"Inspector",price:"Free",sub:"through 2026 · then $5/mo or $50/yr",color:C.blue,features:["Summaries of the reports you upload","A private record of reports you upload","Free for the rest of 2026"],btn:"blue",lbl:"Sign Up →"},
          ]:[
            {title:"Buyer / Seller",price:"Free",sub:"during early access",color:C.green,features:["Browse anonymized inspection reports","See report completeness flags","Look up inspections with privacy-safe fields","Help grow anonymized community data"],btn:"green",lbl:"Sign Up →"},
            {title:"Realtor",price:"Free",sub:"during early access",color:C.gold,features:["Upload & analyze inspection reports","Full AI performance reviews","Completeness flags on every report"],btn:"gold",lbl:"Sign Up →"},
            {title:"Inspector",price:"Free",sub:"during early access",color:C.blue,features:["Summaries of the reports you upload","A private record of reports you upload"],btn:"blue",lbl:"Sign Up →"},
          ]).map(p=>(
            <div key={p.title} style={{...card,borderColor:`${p.color}30`,display:"flex",flexDirection:"column"}}>
              <div style={{color:p.color,fontSize:10,fontFamily:"monospace",letterSpacing:"0.14em",textTransform:"uppercase",marginBottom:7}}>{p.title}</div>
              <div style={{fontSize:"clamp(20px,3vw,24px)",fontWeight:800,color:"#fff",marginBottom:p.sub?2:12}}>{p.price}</div>
              {p.sub&&<div style={{fontSize:11.5,color:C.dim,marginBottom:12}}>{p.sub}</div>}
              <div style={{flex:1,marginBottom:18}}>{p.features.map(f=><div key={f} style={{display:"flex",gap:8,fontSize:13,color:"#777",marginBottom:7}}><span style={{color:p.color,flexShrink:0}}>✓</span>{f}</div>)}</div>
              {p.btn==="green"&&<button style={bGrn} onClick={()=>setShowAuth(true)}>{p.lbl}</button>}
              {p.btn==="gold"&&<button style={{...bGold,width:"100%",justifyContent:"center"}} onClick={()=>setShowAuth(true)}>{p.lbl}</button>}
              {p.btn==="blue"&&<button style={bBlu} onClick={()=>setShowAuth(true)}>{p.lbl}</button>}
            </div>
          ))}
        </div>

        <h2 style={{fontSize:"clamp(18px,3vw,22px)",fontWeight:700,letterSpacing:"-0.02em",marginBottom:18}}>How It Works</h2>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(180px,1fr))",gap:14}}>
          {[
            {n:"01",t:"Drop Your Report",b:"Upload any PDF. We read up to 40 pages and pick out the basics."},
            {n:"02",t:"Confirm Details",b:"We fill in what we can find, like state, year built and property type. You add the rest."},
            {n:"03",t:"Reviewed Before You See It",b:"A person on our team reviews each analysis first. Once released, you get tiered findings: deal breakers, notable issues, and minor observations separately."},
            {n:"04",t:"Ask Better Questions",b:"Use the review to see what the report covered and what to ask next."},
          ].map(s=>(
            <div key={s.n} style={card}><div style={{fontSize:22,fontWeight:800,color:C.gold,fontFamily:"monospace",opacity:0.6,marginBottom:10}}>{s.n}</div><h3 style={{fontSize:14,fontWeight:700,color:"#fff",marginBottom:6}}>{s.t}</h3><p style={{fontSize:12,color:"#666",lineHeight:1.6}}>{s.b}</p></div>
          ))}
        </div>
      </main>}

      {/* UPLOAD */}
      {view==="upload"&&(session?<main style={{maxWidth:680,margin:"0 auto",padding:"24px 16px 80px"}}>
        <h2 style={{fontSize:24,fontWeight:800,letterSpacing:"-0.02em",marginBottom:6}}>Submit Inspection Report</h2>
        <p style={{color:C.dim,fontSize:14,marginBottom:20}}>{uploadStep===0?"Drop your report — we read the key details automatically.":uploadStep===1?"Fill in the details below, then submit for review.":uploadStep===2?"Submitting your report...":"Your report is in the review queue."}</p>
        {PAYMENTS_ENABLED&&session?.profile?.subscription_status==="trial"&&<div style={{display:"flex",alignItems:"center",gap:10,background:"rgba(200,168,75,0.06)",border:"1px solid rgba(200,168,75,0.2)",borderRadius:8,padding:"10px 14px",marginBottom:18,fontSize:13}}><span>🕐</span><span style={{color:C.gold}}>Trial — {trialDays} days remaining.</span><button onClick={()=>navTo("account")} style={{marginLeft:"auto",background:"none",border:"none",color:C.gold,fontSize:12,cursor:"pointer",textDecoration:"underline",fontFamily:"inherit"}}>Manage →</button></div>}
        <StepIndicator step={uploadStep}/>

        {uploadStep===0&&<div>
          <div
            style={{border:`2px dashed ${dragOver?C.gold:"#2a2a2a"}`,borderRadius:12,padding:"48px 24px",textAlign:"center",cursor:"pointer",background:dragOver?"rgba(200,168,75,0.04)":"#0a0a0a",display:"flex",flexDirection:"column",alignItems:"center",gap:12,minHeight:220,justifyContent:"center",transition:"all 0.2s"}}
            onDragOver={e=>{e.preventDefault();setDragOver(true);}} onDragLeave={()=>setDragOver(false)} onDrop={handleDrop} onClick={()=>fileRef.current?.click()}
          >
            <input ref={fileRef} type="file" accept=".txt,.pdf,.doc,.docx" style={{display:"none"}} onChange={e=>handleFile(e.target.files[0])}/>
            {parsing?<><Spinner lg/><span style={{color:C.gold,fontSize:14,fontFamily:"monospace"}}>Reading report...</span><span style={{fontSize:12,color:C.dim}}>Extracting details automatically</span></>
              :<><span style={{fontSize:48}}>📋</span><span style={{color:C.gold,fontSize:15,fontWeight:700}}>Drop your inspection report here</span><span style={{fontSize:13,color:C.dim}}>or tap to browse · PDF, Word, or text</span><span style={{fontSize:11,color:C.faint,marginTop:4}}>Reads up to 40 pages · picks out state, year and property type</span></>}
          </div>
          <div style={{display:"flex",alignItems:"center",gap:12,margin:"18px 0"}}><div style={{flex:1,height:1,background:C.border}}/><span style={{fontSize:12,color:"#444"}}>or paste report text</span><div style={{flex:1,height:1,background:C.border}}/></div>
          <textarea style={{...inp,minHeight:120,resize:"vertical",lineHeight:1.6,fontSize:12,fontFamily:"monospace"}} placeholder="Paste the full inspection report text here..." onChange={e=>{if(e.target.value.length>50)parseReport(e.target.value,"pasted report");}}/>
        </div>}

        {uploadStep===1&&<div style={{animation:"fadeIn 0.2s ease"}}>
          {form.fileName&&<div style={{display:"flex",alignItems:"center",gap:10,...cardSm,marginBottom:14}}><span style={{fontSize:18}}>📄</span><span style={{color:C.gold,fontSize:13,flex:1,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{form.fileName}</span><button onClick={()=>{setUploadStep(0);setForm(f=>({...f,reportText:"",fileName:""}));}} style={{background:"none",border:"none",color:C.dim,cursor:"pointer",fontSize:12,fontFamily:"inherit"}}>✕ Remove</button></div>}
          {hints&&hintLabels(hints).length>0&&<div style={{display:"flex",flexWrap:"wrap",alignItems:"center",gap:8,...cardSm,marginBottom:14,fontSize:12,color:C.dim}}><span>Read from the report:</span>{hintLabels(hints).map(([l,v])=><span key={l} style={{...tag(C.blue),fontSize:11}}>{l} {v}</span>)}</div>}
          {Object.keys(missing).length>0&&<div style={{display:"flex",alignItems:"center",gap:10,background:"rgba(200,168,75,0.06)",border:"1px solid rgba(200,168,75,0.2)",borderRadius:8,padding:"10px 14px",marginBottom:14,fontSize:13,color:C.gold}}>⚠️ {Object.keys(missing).length} field{Object.keys(missing).length>1?"s":""} not found — please fill {Object.keys(missing).length>1?"them":"it"} in.</div>}
          <div style={card}>
            <div style={cTitle}>Inspector Details</div>
            <Field label="Inspector Full Name" value={form.inspectorName} onChange={setField("inspectorName")} placeholder="John Smith" required missing={missing.inspectorName}/>
            <Field label="Company / Firm" value={form.companyName} onChange={setField("companyName")} placeholder="Apex Home Inspections LLC"/>
<Field label="License Number" value={form.licenseNo} onChange={setField("licenseNo")} placeholder="HI-20984 or TREC #12345"/>
            <Field label="Inspection Date" value={form.inspectionDate} onChange={setField("inspectionDate")} type="date"/>
          </div>
          <div style={{...card,marginTop:14}}>
            <div style={cTitle}>Property Address</div>
            <Field label="Street Address" value={form.street} onChange={setField("street")} placeholder="123 Maple Street" required missing={missing.street}/>
            <div style={{display:"grid",gridTemplateColumns:"2fr 1fr 1fr",gap:10}}>
              <Field label="City" value={form.city} onChange={setField("city")} placeholder="Austin" required missing={missing.city}/>
              <Field label="State" value={form.state} onChange={setField("state")} placeholder="TX" required missing={missing.state}/>
              <Field label="ZIP" value={form.zip} onChange={v=>{setField("zip")(v);if(form.street&&form.city&&form.state&&v.length>=5)lookupProperty(form.street,form.city,form.state,v);}} placeholder="78701" required missing={missing.zip}/>
            </div>
            {/* Property data banner */}
            {lookingUp&&<div style={{display:"flex",alignItems:"center",gap:8,padding:"8px 12px",background:"rgba(200,168,75,0.06)",border:"1px solid rgba(200,168,75,0.15)",borderRadius:8,fontSize:12,color:C.gold,marginTop:4}}><Spinner/> Looking up property data...</div>}
            {propertyLookupError&&<div style={{background:"rgba(200,168,75,0.06)",border:"1px solid rgba(200,168,75,0.2)",borderRadius:8,padding:"10px 14px",marginTop:8,fontSize:13,color:C.gold}}>{propertyLookupError}</div>}
            {analysisPaused&&<div style={{marginTop:10}}><AnalysisPausedNotice/></div>}
            {propertyData&&<div style={{background:"rgba(52,152,219,0.06)",border:"1px solid rgba(52,152,219,0.2)",borderRadius:8,padding:"10px 14px",marginTop:4}}>
              <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:6}}><span style={{fontSize:14}}>🏠</span><span style={{color:"#7fb3d3",fontWeight:700,fontSize:13}}>Property data from ATTOM</span></div>
              <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(120px,1fr))",gap:8}}>
                {[
                  ["Year Built",propertyData.yearBuilt||"—"],
                  ["Home Age",propertyData.homeAge?`${propertyData.homeAge} yrs`:"—"],
                  ["Type",propertyData.propertyType||"—"],
                  ["Beds",propertyData.bedrooms||"—"],
                  ["Baths",propertyData.bathrooms||"—"],
                  ["Sq Ft",propertyData.sqft?Number(propertyData.sqft).toLocaleString():"—"],
                ].map(([l,v])=>(
                  <div key={l} style={{textAlign:"center",background:"#0d0d0d",borderRadius:6,padding:"6px 8px"}}>
                    <div style={{fontSize:13,fontWeight:700,color:"#fff"}}>{v}</div>
                    <div style={{fontSize:10,color:C.dim}}>{l}</div>
                  </div>
                ))}
              </div>
              {propertyData.homeAge&&<p style={{color:"#555",fontSize:11,marginTop:8,fontStyle:"italic"}}>AI will use home age ({propertyData.homeAge} years) to calibrate what findings are age-appropriate vs genuine defects.</p>}
            </div>}
          </div>
          {PAYMENTS_ENABLED&&<div style={{...card,marginTop:14}}>
            <div style={cTitle}>Notify Parties <span style={{color:"#444",fontWeight:400}}>(optional)</span></div>
            <p style={{color:C.dim,fontSize:12,marginBottom:14}}>Each party receives an AI-written email that clearly separates major findings from cosmetic observations.</p>
            {[["Buyer Email","buyerEmail","buyer@email.com"],["Seller Email","sellerEmail","seller@email.com"],["Realtor Email","realtorEmail","agent@realty.com"]].map(([l,k,ph])=>(
              <div key={k} style={{marginBottom:12}}><label style={lbl}>{l}</label><input style={inp} type="email" placeholder={ph} value={form[k]} onChange={e=>setField(k)(e.target.value)}/></div>
            ))}
            <p style={{color:"#333",fontSize:10,marginTop:6}}>By providing emails, you confirm consent to contact these parties (CAN-SPAM compliance).</p>
          </div>}
          {UPLOAD_SHARING_CONSENT_ENABLED&&<SharingConsentField checked={shareConsent} onChange={setShareConsent} idPrefix="up"/>}
          <div style={{display:"flex",gap:12,marginTop:18,flexWrap:"wrap"}}>
            <button style={bOut} onClick={()=>setUploadStep(0)}>← Start Over</button>
            <button style={{...bGold,flex:1,justifyContent:"center",opacity:uploading?0.7:1}} onClick={handleAnalyze} disabled={uploading}>{uploading?<><Spinner/> Submitting...</>:"Submit for Review →"}</button>
          </div>
        </div>}

        {uploadStep===2&&<div style={{textAlign:"center",padding:"60px 0",animation:"fadeIn 0.2s ease"}}>
          <span style={{display:"block",width:44,height:44,margin:"0 auto 22px",border:"3px solid rgba(200,168,75,0.2)",borderTopColor:C.gold,borderRadius:"50%",animation:"spin 0.8s linear infinite"}}/>
          <p style={{color:C.gold,fontFamily:"monospace",fontSize:15,marginBottom:10}}>Submitting your report...</p>
          <p style={{color:C.dim,fontSize:13,maxWidth:360,margin:"0 auto 8px"}}>Saving it securely and queuing it for review.</p>
          <p style={{color:"#333",fontSize:11}}>This can take up to a minute for long reports</p>
        </div>}
        {uploadStep===3&&<SubmittedNotice submission={submission} onAnother={()=>{setSubmission(null);setUploadStep(0);}} onMyReports={()=>{loadRegistryReports(session?.token);navTo("myinspections");}}/>}
      </main>:(
        <main style={{maxWidth:680,margin:"0 auto",padding:"24px 16px 80px"}}>
          <div style={{...card,maxWidth:480,margin:"40px auto 0",textAlign:"center"}}>
            <h2 style={{fontSize:22,fontWeight:800,color:"#fff",letterSpacing:"-0.02em",marginBottom:10}}>Sign in to analyze a report</h2>
            <p style={{color:C.dim,fontSize:14,lineHeight:1.7,marginBottom:20}}>Sign in is required to analyze a report. It is free during early access — no charges.</p>
            <div style={{display:"flex",gap:10,justifyContent:"center",flexWrap:"wrap"}}>
              <button style={bGold} onClick={()=>{setAuthIntent({mode:"signin"});setShowAuth(true);}}>Sign In →</button>
              <button style={bOut} onClick={()=>{setAuthIntent({mode:"signup"});setShowAuth(true);}}>Create account →</button>
            </div>
          </div>
        </main>
      ))}

      {/* REPORT VIEW */}
      {view==="report"&&analysisResult&&(analysisResult.reviewStatus==="pending"
        ?<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}><UnderReviewNotice report={analysisResult} onBack={()=>navTo(isStaff?"database":"myinspections")}/></main>
        :<ReportView report={analysisResult} analysisPaused={analysisPaused} allowPdf={!isStaff&&analysisResult.reviewStatus==="complete"} onSendEmails={sendEmails} emailSending={emailSending} emailSent={emailSent} onBack={()=>navTo(isStaff?"database":"myinspections")} token={session?.token}/>)}


      {/* REGISTRY / MY INSPECTIONS */}
      {(view==="database"||view==="myinspections")&&((view==="database"&&!publicCatalog)||(view==="myinspections"&&!session)
        ?<main style={{maxWidth:960,margin:"0 auto"}}><ComingSoonInsights onSignIn={session?undefined:()=>setShowAuth(true)}/></main>
        :<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16,flexWrap:"wrap",gap:10}}>
          <div>
            <h2 style={{fontSize:24,fontWeight:800,letterSpacing:"-0.02em",marginBottom:4}}>{view==="myinspections"?(isInspector?"My Inspections":"My Reports"):"Inspector Registry"}</h2>
            <p style={{color:C.dim,fontSize:14}}>{view==="myinspections"?(isInspector?"The inspection reports you've submitted, grouped by city and state.":"The reports you've submitted, grouped by city and state."):"Organized by city and state. Multiple inspections in the same area are grouped together."}</p>
          </div>
          <button onClick={()=>loadRegistryReports(session?.token)} style={bGhost}>↻ Refresh</button>
        </div>

        {/* Search */}
        <div style={{...cardSm,marginBottom:20,display:"flex",gap:10,alignItems:"center"}}>
          <span style={{fontSize:16}}>🔍</span>
          <input
            style={{...inp,flex:1,fontSize:14,border:"none",background:"transparent",padding:"4px 0"}}
            placeholder="Search by city, state, or date..."
            value={registrySearch}
            onChange={e=>setRegistrySearch(e.target.value)}
          />
          {registrySearch&&<button onClick={()=>setRegistrySearch("")} style={{background:"none",border:"none",color:C.dim,cursor:"pointer",fontSize:16}}>✕</button>}
        </div>

        {(view==="myinspections"?(isStaff?[]:reports):reports).length===0?(
          <div style={{textAlign:"center",padding:"60px 0",border:`1px dashed ${C.border}`,borderRadius:12}}>
            <div style={{fontSize:48,marginBottom:14}}>🔍</div>
            <p style={{color:C.dim,marginBottom:6}}>{view==="myinspections"?(isInspector?"You haven't submitted any inspections yet.":"You haven't submitted any reports yet."):session?"No reports found. Submit the first one.":"Sign in to view all reports."}</p>
            <button style={{...bGold,marginTop:14}} onClick={()=>session?navTo("upload"):setShowAuth(true)}>{session?"Submit a Report":"Sign In to View"}</button>
          </div>
        ):(()=>{
          const ownOnly=view==="myinspections";
          // Non-staff get_reports returns only the caller's own reports.
          const src=ownOnly?(isStaff?[]:reports):reports;
          const q=(registrySearch||"").toLowerCase();
          const filtered=q?src.filter(r=>
            formatCityState(r).toLowerCase().includes(q)||(r.date||"").toLowerCase().includes(q)||String(r.inspectionYear||"").includes(q)
          ):src;

          if(filtered.length===0)return(
            <div style={{textAlign:"center",padding:"40px",border:`1px dashed ${C.border}`,borderRadius:12}}>
              <p style={{color:C.dim}}>No reports match "{registrySearch}"</p>
              <button onClick={()=>setRegistrySearch("")} style={{...bGhost,marginTop:12}}>Clear search</button>
            </div>
          );

          // Group by city/state (or date). Never by street address.
          const grouped={};
          filtered.forEach(r=>{
            const key=locationGroupKey(r);
            if(!grouped[key])grouped[key]=[];
            grouped[key].push(r);
          });

          return(
            <div style={{display:"flex",flexDirection:"column",gap:28}}>
              {Object.entries(grouped).sort(([a],[b])=>a.localeCompare(b)).map(([address,propReports])=>(
                <div key={address}>
                  {/* Property group header */}
                  <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:14,paddingBottom:10,borderBottom:`2px solid ${C.border}`}}>
                    <span style={{color:C.gold,fontSize:18}}>📍</span>
                    <div style={{flex:1}}>
                      <h3 style={{fontSize:16,fontWeight:700,color:"#fff",marginBottom:2}}>{address}</h3>
                      <span style={{color:C.dim,fontSize:12}}>{propReports.length} inspection report{propReports.length!==1?"s":""} on file</span>
                    </div>
                    <span style={{...tag(C.blue),fontSize:11,padding:"4px 10px"}}>{propReports.length} report{propReports.length!==1?"s":""}</span>
                  </div>
                  <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(300px,1fr))",gap:14}}>
                    {propReports.map((r,ri)=>{
                      const a=(r.analysis&&typeof r.analysis==="object")?r.analysis:{};
                      const analyzed=r.reviewStatus==="complete"&&(!!a.summary||(a.dealBreakers||[]).length>0||(a.notableIssues||[]).length>0||completenessFacts(a));
                      return (
                      <div key={r.id||`${address}-${ri}`} style={{...card,position:"relative"}}>
                        <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:10}}>
                          <div style={{flex:1,minWidth:0,marginRight:10}}>
                            <div style={{fontWeight:700,fontSize:15,color:"#fff",marginBottom:2,overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{reportLabel(r)}</div>
                            {locationLine(r,r.date||r.createdAt||r.created_at)&&<div style={{color:C.dim,fontSize:12}}>{locationLine(r,r.date||r.createdAt||r.created_at)}</div>}
                          </div>
                            {analyzed
                            ? <ReportCompletenessFlags analysis={a} compact/>
                            : <span style={{...tag(r.reviewStatus==="rejected"?C.red:C.gold),fontSize:10,fontWeight:700,padding:"4px 10px",whiteSpace:"nowrap"}}>{r.reviewStatus==="rejected"?"Not released":"⋯ Under review"}</span>}
                        </div>
                        
                        {analyzed
                          ? (a.summary?<p style={{color:"#777",fontSize:12,lineHeight:1.6,marginBottom:10,overflow:"hidden",display:"-webkit-box",WebkitLineClamp:2,WebkitBoxOrient:"vertical"}}>{String(a.summary).slice(0,120)}…</p>:null)
                          : <p style={{color:C.dim,fontSize:12,lineHeight:1.6,marginBottom:10,fontStyle:"italic"}}>{r.reviewStatus==="rejected"?"This report was not released.":"Waiting for a team review. The analysis appears here once it is released."}</p>}
                <div style={{display:"flex",flexWrap:"wrap",justifyContent:"center",alignItems:"center",gap:8,marginTop:4}}>
                          {r.reviewStatus==="complete"&&<ShareToEmailButton report={r} session={session} showToast={showToast}/>}
                          {r.reviewStatus!=="rejected"&&<button style={{background:"none",border:"none",color:C.gold,fontSize:13,cursor:"pointer",fontWeight:600,fontFamily:"inherit",whiteSpace:"nowrap",padding:"5px 4px"}} onClick={()=>viewReport(r)}>{r.reviewStatus==="pending"?"Status →":"Full Review →"}</button>}
                        </div>
{(r.canFlag||r.impactedSale)&&(
                          <div style={{marginTop:10,textAlign:"center"}}>
                            {r.canFlag?(
                              <button
                                onClick={e=>{e.stopPropagation();toggleImpact(r);}}
                                title={r.impactedSale?"Flagged as impacting the sale — click to remove":"Flag this inspection as having impacted the sale"}
                                style={{display:"inline-flex",alignItems:"center",gap:6,cursor:"pointer",fontFamily:"inherit",fontSize:11,fontWeight:600,padding:"4px 10px",borderRadius:6,border:`1px solid ${r.impactedSale?C.gold:C.border2}`,background:r.impactedSale?`${C.gold}1f`:"transparent",color:r.impactedSale?C.gold:C.muted}}
                              >⚑ {r.impactedSale?"Impacted the sale ✓":"Did this impact the sale?"}</button>
                            ):(
                              <span style={{...tag(C.gold),fontSize:11,fontWeight:600,padding:"4px 10px"}}>⚑ Impacted the sale</span>
                            )}
                          </div>
                        )}
                        
                        {isAdmin&&isPublicReportId(r.id)&&(
                          <button
                            title="Delete report"
                            aria-label="Delete report"
                            onClick={e=>{e.stopPropagation();deleteReport(r.id);}}
                            onMouseEnter={e=>{e.currentTarget.style.color=C.red;}}
                            onMouseLeave={e=>{e.currentTarget.style.color=C.dim;}}
                            style={{position:"absolute",bottom:12,right:14,background:"none",border:"none",color:C.dim,cursor:"pointer",padding:4,lineHeight:0,borderRadius:6}}
                          >
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M3 6h18"/>
                              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                              <line x1="10" y1="11" x2="10" y2="17"/>
                              <line x1="14" y1="11" x2="14" y2="17"/>
                            </svg>
                          </button>
                        )}
                      </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          );
        })()}
      </main>)}

      {/* REPORTS DASHBOARD */}
      {view==="reports"&&(isStaff?(
        <main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}>
          <Suspense fallback={<div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/></div>}>
            <StaffViews view="reports" session={session} showToast={showToast}/>
          </Suspense>
        </main>
      ):(publicCatalog?(session?<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}><ReportsDashboard session={session} showToast={showToast}/></main>:<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}><h2 style={{fontSize:24,fontWeight:800,letterSpacing:"-0.02em",marginBottom:16}}>Reports Dashboard</h2><LockedTeaser onUnlock={()=>setShowAuth(true)} title="Sign in to continue" subtitle="Public pages show state or metro totals only, not individual inspectors or reports."/></main>):<main style={{maxWidth:960,margin:"0 auto"}}><ComingSoonInsights onSignIn={session?undefined:()=>setShowAuth(true)}/></main>))}

      {/* SHARED REPORT (account-gated open) */}
      {view==="shared"&&<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}>
        {!session?(
          <div style={{textAlign:"center",padding:"60px 16px"}}>
            <div style={{fontSize:48,marginBottom:14}}>🔒</div>
            <h2 style={{fontSize:22,fontWeight:800,color:"#fff",marginBottom:8}}>Sign in to view this report</h2>
            <p style={{color:C.dim,fontSize:14,marginBottom:20}}>This report was shared with you securely. Sign in or create an account to open it.</p>
            <button style={bGold} onClick={()=>setShowAuth(true)}>Sign In / Sign Up →</button>
          </div>
        ):sharedLoading?(
          <div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/><p style={{color:C.dim,marginTop:16,fontSize:14}}>Opening report...</p></div>
        ):sharedError?(
          <div style={{textAlign:"center",padding:"60px 16px"}}>
            <div style={{fontSize:48,marginBottom:14}}>⚠️</div>
            <p style={{color:C.red,fontSize:15,marginBottom:16}}>{sharedError}</p>
            <div style={{display:"flex",gap:10,justifyContent:"center",flexWrap:"wrap"}}>
              {sharedEmailMismatch&&<button style={bGold} onClick={()=>{clearSession();setSession(null);setShowAuth(true);}}>Sign In</button>}
              <button style={bOut} onClick={()=>{setView("home");setSharedToken(null);setSharedReport(null);setSharedEmailMismatch(false);window.history.replaceState({},"","/");}}>← Go Home</button>
            </div>
          </div>
        ):sharedReport?(sharedReport.reviewStatus==="pending"?(
          <UnderReviewNotice report={sharedReport} onBack={()=>{setView("home");setSharedToken(null);setSharedReport(null);window.history.replaceState({},"","/");}}/>
        ):(
          <ReportView
            report={sharedReport}
            analysisPaused={false}
            allowPdf={false}
            onSendEmails={sendEmails}
            emailSending={emailSending}
            emailSent={emailSent}
            token={session?.token}
            onBack={()=>{setView("home");setSharedToken(null);setSharedReport(null);window.history.replaceState({},"","/");}}
          />
        )):(
          <div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/></div>
        )}
      </main>}

      {/* RANKINGS */}
      {view==="template"&&(session?<main style={{maxWidth:860,margin:"0 auto",padding:"24px 16px 80px"}}><InspectionTemplateView session={session} showToast={showToast} onAnalyzed={onTemplateAnalyzed}/></main>:<main style={{maxWidth:960,margin:"0 auto",padding:"60px 16px",textAlign:"center"}}><p style={{color:C.dim,fontSize:16,marginBottom:20}}>Sign in to use the inspection template.</p><button style={bGold} onClick={()=>setShowAuth(true)}>Sign In →</button></main>)}

      {view==="rankings"&&(isStaff?(
        <main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}>
          <Suspense fallback={<div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/></div>}>
            <StaffViews view="rankings" session={session} showToast={showToast} reports={reports} onRefresh={()=>loadRegistryReports(session?.token)}/>
          </Suspense>
        </main>
      ):<main style={{maxWidth:960,margin:"0 auto"}}><ComingSoonInsights onSignIn={session?undefined:()=>setShowAuth(true)}/></main>)}

      {/* ACCOUNT */}
      {view==="terms"&&<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}><TermsPage/></main>}
      {PRIVACY_PAGES_ENABLED&&view==="privacy"&&<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}><Suspense fallback={<div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/></div>}>{PrivacyPolicy?<PrivacyPolicy/>:null}</Suspense></main>}
      {PRIVACY_PAGES_ENABLED&&view==="contact"&&<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}><PrivacyPagesPlaceholder title="Contact and takedown"/></main>}
{view==="metrics"&&(isAdmin?<main style={{maxWidth:1100,margin:"0 auto",padding:"24px 16px 80px"}}><AdminMetricsView session={session} showToast={showToast}/></main>:<main style={{maxWidth:960,margin:"0 auto",padding:"60px 16px",textAlign:"center"}}><p style={{color:C.dim,fontSize:16}}>Admin access required.</p></main>)}
      {view==="review"&&((isAdmin||(isAnalyst&&REVIEW_QUEUE_ANALYST_ENABLED))?<main style={{maxWidth:1100,margin:"0 auto",padding:"24px 16px 80px"}}><Suspense fallback={<div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/></div>}><StaffViews view="review" session={session} showToast={showToast} onChanged={()=>loadRegistryReports(session?.token)}/></Suspense></main>:<main style={{maxWidth:960,margin:"0 auto",padding:"60px 16px",textAlign:"center"}}><p style={{color:C.dim,fontSize:16}}>Admin access required.</p></main>)}
      {view==="disputes"&&(isStaff?<main style={{maxWidth:1100,margin:"0 auto",padding:"24px 16px 80px"}}><Suspense fallback={<div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/></div>}><StaffViews view="disputes" session={session} showToast={showToast}/></Suspense></main>:<main style={{maxWidth:960,margin:"0 auto",padding:"60px 16px",textAlign:"center"}}><p style={{color:C.dim,fontSize:16}}>Dispute analyst access required.</p></main>)}
      {VAL_ENABLED&&view==="val"&&(session?<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}><Suspense fallback={<div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/></div>}><ValViews token={session.token} confirmToken={valConfirmToken} onConfirmDone={()=>setValConfirmToken(null)} onSessionExpired={()=>{clearSession();setSession(null);setServerRole(null);setView("home");showToast("Your session expired. Please sign in again.","error");}} onGoMyReports={()=>navTo("myinspections")}/></Suspense></main>:<main style={{maxWidth:960,margin:"0 auto",padding:"60px 16px",textAlign:"center"}}><p style={{color:C.dim,fontSize:16,marginBottom:20}}>Sign in to continue.</p><button style={bGold} onClick={()=>setShowAuth(true)}>Sign In →</button></main>)}
      {view==="outreach"&&(session?<main style={{maxWidth:1100,margin:"0 auto",padding:"24px 16px 80px"}}><AdminOutreachView session={session} showToast={showToast} isAdmin={isAdmin}/></main>:<main style={{maxWidth:960,margin:"0 auto",padding:"60px 16px",textAlign:"center"}}><p style={{color:C.dim,fontSize:16,marginBottom:20}}>Sign in to invite others and spread the word.</p><button style={bGold} onClick={()=>setShowAuth(true)}>Sign In →</button></main>)}
      {view==="account"&&session&&<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}><AccountPage profile={session.profile} token={session.token} showToast={showToast} serverRole={serverRole} isAdmin={isAdmin} onStatusChange={(s)=>{setSession(saveSession({...session,profile:{...session.profile,subscription_status:s}}));}} onViewAsChange={(r)=>{setSession(saveSession({...session,profile:{...session.profile,viewAs:r||null}}));showToast(r?`Now previewing as ${r}.`:"Restored admin view.");}}/></main>}

      {/* DIRECTORY */}
      {view==="directory"&&(!publicCatalog
        ?<main style={{maxWidth:960,margin:"0 auto"}}><ComingSoonInsights onSignIn={session?undefined:()=>setShowAuth(true)}/></main>
        :<main style={{maxWidth:960,margin:"0 auto",padding:"24px 16px 80px"}}>
        <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",marginBottom:20,flexWrap:"wrap",gap:12}}>
          <div><h2 style={{fontSize:24,fontWeight:800,marginBottom:4,letterSpacing:"-0.02em"}}>Inspector Directory</h2><p style={{color:C.dim,fontSize:14}}>Find inspectors in your area.</p></div>
          <button style={bGold} onClick={()=>{setAuthIntent({mode:"signup",role:"inspector"});setShowAuth(true);}}>Register as Inspector — Free during early access →</button>
        </div>
        <div style={{textAlign:"center",padding:"60px 0",border:`1px dashed ${C.border}`,borderRadius:12}}>
          <div style={{fontSize:48,marginBottom:14}}>🔍</div>
          <p style={{color:C.dim,marginBottom:6}}>No inspectors listed yet.</p>
          <p style={{color:"#444",fontSize:13}}>Be the first to register.</p>
          <button style={{...bGold,marginTop:18}} onClick={()=>{setAuthIntent({mode:"signup",role:"inspector"});setShowAuth(true);}}>Register Now →</button>
        </div>
      </main>)}

      <Disclaimer/>
    </div>
  );
}

// ── SHARE TO EMAIL (account-gated link) ──────────────────────
function ShareToEmailButton({report,session,showToast}){
  const [open,setOpen]=useState(false);
  const [email,setEmail]=useState("");
  const [sending,setSending]=useState(false);
  const isSaved = isPublicReportId(report?.id);

  const send=async()=>{
    if(!email||!/.+@.+\..+/.test(email)){showToast("Enter a valid email address.","error");return;}
    if(!session?.token){showToast("Sign in to send.","error");return;}
    setSending(true);
    try{
      const res=await fetch("/api/share",{
        method:"POST",
        headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.token}`},
        body:JSON.stringify({
          action:"send",
          reportId:report.id,
          recipientEmail:email,
          inspectorName:"",
          propertyAddress:formatCityState(report)||"",
        }),
      });
      const data=await res.json().catch(()=>({}));
      if(!res.ok)throw new Error(data.error||"Failed to send.");
      showToast(`Secure link sent to ${email} ✓`);
      setEmail("");setOpen(false);
    }catch(e){showToast(e.message,"error");}
    finally{setSending(false);}
  };

  if(!isSaved)return null;

  return (
    <>
      <button title="Email a secure link to this report" onClick={e=>{e.stopPropagation();setOpen(true);}} style={{...bGhost,fontSize:12,padding:"5px 10px",gap:6,whiteSpace:"nowrap"}}>✉ Send</button>
      {open&&(
        <div style={mOv} onClick={e=>{e.stopPropagation();setOpen(false);}}>
          <div style={{...mBox,maxWidth:420}} onClick={e=>e.stopPropagation()}>
            <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
              <h3 style={{fontSize:16,fontWeight:800,color:"#fff"}}>Email this report</h3>
              <button onClick={()=>setOpen(false)} style={{background:"none",border:"none",color:C.dim,fontSize:20,cursor:"pointer"}}>✕</button>
            </div>
            <p style={{color:C.dim,fontSize:13,marginBottom:14,lineHeight:1.6}}>We&apos;ll email a secure link. The recipient must sign in or create an InspectorTrust account to open the report.</p>
            <label style={lbl}>Recipient email</label>
            <input style={inp} type="email" placeholder="recipient@email.com" value={email} onChange={e=>setEmail(e.target.value)} onKeyDown={e=>e.key==="Enter"&&send()}/>
            <button onClick={send} disabled={sending} style={{...bGold,width:"100%",justifyContent:"center",marginTop:14,opacity:sending?0.7:1}}>{sending?<><Spinner/> Sending...</>:"Send Secure Link →"}</button>
          </div>
        </div>
      )}
    </>
  );
}

// ── INSPECTION TEMPLATE (Supabase-backed · photos · analyze) ──
const TPL_WEIGHTS = {
  Heavy:{c:C.red,blurb:"Major system / safety. Drives the report and the deal."},
  Moderate:{c:C.gold,blurb:"Important, but rarely deal-breaking alone."},
  Low:{c:C.green,blurb:"Minor / cosmetic / age-appropriate. Note, don't inflate."},
};
const TPL_CONDITIONS=["Acceptable","Marginal","Deficient","Not Present","Not Inspected"];
const TPL_CONDCOLOR={Acceptable:C.green,Marginal:"#d8a13a",Deficient:C.red,"Not Present":C.dim,"Not Inspected":C.dim};
const tplId=()=>Math.random().toString(36).slice(2,9);
const tmk=(label,weight,critical=false)=>({id:tplId(),label,weight,critical});
const TPL_STANDARD=[
  ["Grounds & Site",[tmk("Grading slopes away from the foundation","Heavy",true),tmk("Exterior stairs, railings & handrails","Heavy",true),tmk("Retaining walls","Moderate"),tmk("Driveway & walkways","Low"),tmk("Vegetation in contact with the structure","Low")]],
  ["Roof",[tmk("Roof covering — condition & remaining life","Heavy",true),tmk("Flashing & penetrations","Moderate"),tmk("Gutters & downspouts discharge away from foundation","Moderate"),tmk("Chimney exterior, crown & cap","Moderate"),tmk("Skylights","Low")]],
  ["Exterior / Envelope",[tmk("Foundation — visible cracks / movement","Heavy",true),tmk("Decks, porches, balconies — ledger, attachment, railings","Heavy",true),tmk("Wall cladding / siding / trim","Moderate"),tmk("Exterior doors & windows — seals & operation","Moderate"),tmk("Soffits, fascia, eaves","Low"),tmk("Caulking & weather sealing","Low")]],
  ["Structure",[tmk("Foundation / slab / basement / crawlspace","Heavy",true),tmk("Roof framing / trusses — gusset plates, modifications","Heavy",true),tmk("Moisture / wood rot / pest damage in structure","Heavy",true),tmk("Floor framing & subfloor","Heavy"),tmk("Wall framing","Heavy"),tmk("Signs of settlement / movement","Heavy")]],
  ["Electrical",[tmk("Service entrance & capacity (amps)","Heavy",true),tmk("Main panel & breakers — double-taps, labeling, condition","Heavy",true),tmk("Branch wiring — type, condition, no exposed splices","Heavy",true),tmk("GFCI protection (kitchen / bath / exterior / garage)","Heavy",true),tmk("Smoke alarms — present & functional","Heavy",true),tmk("Carbon monoxide alarms — present & functional","Heavy",true),tmk("Grounding & bonding","Heavy"),tmk("Subpanels","Heavy"),tmk("AFCI protection","Moderate"),tmk("Outlets, switches & fixtures (representative sample)","Moderate")]],
  ["Plumbing",[tmk("Water supply lines — material, condition, pressure","Heavy",true),tmk("Drain, waste & vent system","Heavy",true),tmk("Water heater — age, condition, capacity","Heavy",true),tmk("Water heater TPR valve & discharge piping","Heavy",true),tmk("Gas supply lines & shutoffs","Heavy",true),tmk("Fixtures, faucets & drains — leaks & function","Moderate"),tmk("Functional flow & drainage","Moderate"),tmk("Sump pump","Moderate"),tmk("Well / septic indicators (if applicable)","Moderate")]],
  ["HVAC",[tmk("Heating system — type, age, operation","Heavy",true),tmk("Cooling system — type, age, operation","Heavy",true),tmk("Heat exchanger / combustion / flue venting (CO risk)","Heavy",true),tmk("Ductwork — condition, leaks, insulation","Moderate"),tmk("Thermostat & controls","Low"),tmk("Filters","Low"),tmk("Refrigerant line condition","Low")]],
  ["Interior",[tmk("Active leaks / moisture / suspected mold","Heavy",true),tmk("Interior stairs, railings & guardrails","Heavy",true),tmk("Garage — firewall / fire separation","Heavy",true),tmk("Garage door — auto-reverse & photo-eye safety","Heavy",true),tmk("Walls & ceilings — cracks, stains","Moderate"),tmk("Windows & doors — operation, glazing","Moderate"),tmk("Floors — condition & slope","Moderate")]],
  ["Insulation & Ventilation",[tmk("Dryer vent — material & termination (fire risk)","Moderate"),tmk("Attic insulation — type & depth / R-value","Moderate"),tmk("Attic ventilation","Moderate"),tmk("Bathroom / kitchen exhaust vents to exterior","Low"),tmk("Vapor barriers","Low")]],
  ["Fireplace & Chimney",[tmk("Flue / liner","Heavy",true),tmk("Firebox & damper","Moderate"),tmk("Gas fireplace operation & venting","Moderate"),tmk("Hearth extension & clearances","Moderate")]],
  ["Built-in Appliances",[tmk("Range / cooktop / oven","Moderate"),tmk("Range hood / exhaust","Low"),tmk("Dishwasher","Low"),tmk("Garbage disposal","Low"),tmk("Built-in microwave","Low")]],
];
const buildTplStandard=()=>TPL_STANDARD.map(([title,items])=>({id:tplId(),title,items:items.map(i=>({...i,id:tplId()}))}));

function downscaleImage(file,maxDim=1600,quality=0.7){
  return new Promise((resolve,reject)=>{
    const img=new Image();const url=URL.createObjectURL(file);
    img.onload=()=>{URL.revokeObjectURL(url);let w=img.width,h=img.height;
      if(w>maxDim||h>maxDim){const s=maxDim/Math.max(w,h);w=Math.round(w*s);h=Math.round(h*s);}
      const cv=document.createElement("canvas");cv.width=w;cv.height=h;cv.getContext("2d").drawImage(img,0,0,w,h);
      resolve(cv.toDataURL("image/jpeg",quality));};
    img.onerror=()=>{URL.revokeObjectURL(url);reject(new Error("Could not read image"));};
    img.src=url;
  });
}

function InspectionTemplateView({session,showToast,onAnalyzed}){
  const [sections,setSections]=useState(buildTplStandard);
  const [basic,setBasic]=useState({inspectorName:"",license:"",company:"",date:new Date().toISOString().slice(0,10),street:"",city:"",state:"",zip:"",client:"",yearBuilt:"",weather:"",buyerEmail:"",sellerEmail:"",realtorEmail:""});
  const [fills,setFills]=useState({});
  const [shareConsent,setShareConsent]=useState(false);
  const [editMode,setEditMode]=useState(false);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [analyzing,setAnalyzing]=useState(false);
  const [uploadingId,setUploadingId]=useState(null);
  const userId=session?.profile?.id||"anon";
  const AUTOSAVE_KEY=`it_tpl_autosave_${userId}`;
  const DRAFTS_KEY=`it_tpl_drafts_${userId}`;
  const [lastSaved,setLastSaved]=useState(null);
  const [restored,setRestored]=useState(false);
  const [drafts,setDrafts]=useState([]);
  const [showDrafts,setShowDrafts]=useState(false);

  useEffect(()=>{(async()=>{
    try{
      const res=await fetch("/api/template",{method:"POST",headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.token}`},body:JSON.stringify({action:"get"})});
      const data=await res.json();
      if(res.ok&&data.template){
        if(Array.isArray(data.template.sections))setSections(data.template.sections);
        if(data.template.identity)setBasic(b=>({...b,...data.template.identity}));
      }
    }catch(e){/* fall back to standard */}
    finally{setLoading(false);}
  })();},[]);

  // Auto-save the in-progress inspection to this device (debounced ~0.8s after typing stops).
  useEffect(()=>{
    if(loading)return;
    const t=setTimeout(()=>{
      try{
        const anyFill=Object.values(fills).some(f=>f&&(f.condition||f.notes||(f.photos&&f.photos.length)));
        if(!anyFill&&!basic.street&&!basic.client)return; // nothing worth saving yet
        localStorage.setItem(AUTOSAVE_KEY,JSON.stringify({basic,fills,sections,savedAt:Date.now()}));
        setLastSaved(Date.now());
      }catch{}
    },800);
    return ()=>clearTimeout(t);
  },[basic,fills,sections,loading]);

  // On load (once the template has loaded), resume any in-progress draft + read saved drafts.
  useEffect(()=>{
    if(loading)return;
    try{
      const raw=localStorage.getItem(AUTOSAVE_KEY);
      if(raw){
        const d=JSON.parse(raw);
        const hasWork=d&&(Object.keys(d.fills||{}).length||(d.basic&&(d.basic.street||d.basic.client)));
        if(hasWork){
          if(d.basic)setBasic(b=>({...b,...d.basic}));
          if(d.fills)setFills(d.fills);
          if(Array.isArray(d.sections)&&d.sections.length)setSections(d.sections);
          setRestored(true);setLastSaved(d.savedAt||null);
        }
      }
      const dr=localStorage.getItem(DRAFTS_KEY);
      if(dr){const arr=JSON.parse(dr);if(Array.isArray(arr))setDrafts(arr);}
    }catch{}
  },[loading]);

  const setBf=(k,v)=>setBasic(b=>({...b,[k]:v}));
  const setFill=(id,patch)=>setFills(f=>({...f,[id]:{condition:"",notes:"",photos:[],...f[id],...patch}}));

  const fmtTime=(ts)=>{try{const d=new Date(ts);const sameDay=d.toDateString()===new Date().toDateString();const time=d.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"});return sameDay?time:`${d.toLocaleDateString([],{month:"short",day:"numeric"})} ${time}`;}catch{return "";}};
  const countFills=(f)=>Object.values(f||{}).filter(x=>x&&x.condition).length;
  const saveDraft=()=>{
    const defaultName=[basic.street,basic.city].filter(Boolean).join(", ")||basic.client||"Untitled draft";
    const name=(window.prompt("Name this saved draft — usually the property address:",defaultName)||"").trim();
    if(!name)return;
    try{
      const entry={id:Date.now().toString(36),name,savedAt:Date.now(),basic,fills,sections};
      setDrafts(prev=>{const next=[entry,...prev.filter(d=>d.name!==name)].slice(0,40);try{localStorage.setItem(DRAFTS_KEY,JSON.stringify(next));}catch{}return next;});
      showToast(`Draft saved as "${name}" ✓`);
    }catch{showToast("Could not save draft on this device.","error");}
  };
  const openDraft=(d)=>{
    if(!window.confirm(`Open "${d.name}"? This replaces what's currently on screen.`))return;
    if(d.basic)setBasic(b=>({...b,...d.basic}));
    setFills(d.fills||{});
    if(Array.isArray(d.sections)&&d.sections.length)setSections(d.sections);
    setRestored(true);setShowDrafts(false);
    showToast(`Opened "${d.name}".`);
  };
  const deleteDraft=(id)=>{
    if(!window.confirm("Delete this saved draft? This can't be undone."))return;
    setDrafts(prev=>{const next=prev.filter(d=>d.id!==id);try{localStorage.setItem(DRAFTS_KEY,JSON.stringify(next));}catch{}return next;});
  };
  const startFresh=()=>{
    if(!window.confirm("Start a new blank inspection? Your in-progress work will be cleared. (Saved drafts are kept.)"))return;
    setFills({});
    setShareConsent(false);
    setBasic(b=>({inspectorName:b.inspectorName,license:b.license,company:b.company,date:new Date().toISOString().slice(0,10),street:"",city:"",state:"",zip:"",client:"",yearBuilt:"",weather:"",buyerEmail:"",sellerEmail:"",realtorEmail:""}));
    try{localStorage.removeItem(AUTOSAVE_KEY);}catch{}
    setRestored(false);setLastSaved(null);setShowDrafts(false);
  };

  const saveTemplate=async()=>{
    setSaving(true);
    try{
      const identity={inspectorName:basic.inspectorName,license:basic.license,company:basic.company};
      const res=await fetch("/api/template",{method:"POST",headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.token}`},body:JSON.stringify({action:"save",template:{sections,identity}})});
      const data=await res.json();
      if(!res.ok)throw new Error(data.error||"Save failed");
      showToast("Saved — this is now your template for every inspection ✓");
    }catch(e){showToast(e.message,"error");}
    finally{setSaving(false);}
  };
  const resetStandard=()=>{if(!window.confirm("Reset to the recommended standard template? Custom items will be removed."))return;setSections(buildTplStandard());setFills({});showToast("Reset to the standard template.");};

  const addPhotos=async(id,fileList)=>{
    const files=Array.from(fileList||[]);if(!files.length)return;
    setUploadingId(id);
    try{
      for(const file of files){
        const reason=photoRejection(file);
        if(reason){showToast(reason,"error");continue;}
        const dataUrl=await downscaleImage(file);
        const res=await fetch("/api/template",{method:"POST",headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.token}`},body:JSON.stringify({action:"upload_photo",dataUrl})});
        const data=await res.json();
        if(!res.ok)throw new Error(data.error||"Upload failed");
        setFills(f=>{const cur=f[id]||{condition:"",notes:"",photos:[]};return {...f,[id]:{...cur,photos:[...(cur.photos||[]),{path:data.path,preview:data.url}]}};});
      }
    }catch(e){showToast("Photo: "+e.message,"error");}
    finally{setUploadingId(null);}
  };
  const removePhoto=(id,idx)=>setFills(f=>{const cur=f[id];if(!cur)return f;return {...f,[id]:{...cur,photos:cur.photos.filter((_,i)=>i!==idx)}};});

  const addItem=(sid)=>setSections(s=>s.map(sec=>sec.id===sid?{...sec,items:[...sec.items,{id:tplId(),label:"New item",weight:"Moderate",critical:false,custom:true}]}:sec));
  const updateItem=(sid,iid,patch)=>setSections(s=>s.map(sec=>sec.id===sid?{...sec,items:sec.items.map(it=>it.id===iid?{...it,...patch}:it)}:sec));
  const removeItem=(sid,iid)=>setSections(s=>s.map(sec=>sec.id===sid?{...sec,items:sec.items.filter(it=>it.id!==iid)}:sec));
  const addSection=()=>setSections(s=>[...s,{id:tplId(),title:"New Section",items:[],custom:true}]);
  const updateSection=(sid,t)=>setSections(s=>s.map(sec=>sec.id===sid?{...sec,title:t}:sec));
  const removeSection=(sid)=>{if(window.confirm("Delete this entire section?"))setSections(s=>s.filter(sec=>sec.id!==sid));};

  const allItems=sections.flatMap(s=>s.items);
  const completed=allItems.filter(i=>fills[i.id]?.condition).length;
  const defs=allItems.filter(i=>fills[i.id]?.condition==="Deficient");
  const heavyDef=defs.filter(i=>i.weight==="Heavy").length;
  const modDef=defs.filter(i=>i.weight==="Moderate").length;
  const lowDef=defs.filter(i=>i.weight==="Low").length;

  const serialize=()=>{
    const addr=[basic.street,basic.city,basic.state,basic.zip].filter(Boolean).join(", ");
    let out=`HOME INSPECTION REPORT (completed checklist via InspectorTrust template)\n`;
    out+=`Inspector: ${basic.inspectorName||"Unknown"} | License: ${basic.license||"N/A"} | Company: ${basic.company||"N/A"}\n`;
    out+=`Property: ${addr||"N/A"} | Date: ${basic.date||"N/A"} | Year Built: ${basic.yearBuilt||"Unknown"} | Weather: ${basic.weather||"N/A"}\nClient: ${basic.client||"N/A"}\n\n`;
    for(const sec of sections){
      if(!sec.items.some(it=>fills[it.id]?.condition))continue;
      out+=`== ${sec.title} ==\n`;
      for(const it of sec.items){
        const f=fills[it.id];if(!f?.condition)continue;
        out+=`[${it.weight.toUpperCase()}]${it.critical?"[CRITICAL]":""} ${it.label}: ${f.condition}\n`;
        if(f.notes)out+=`   Notes: ${f.notes}\n`;
        if(f.photos?.length)out+=`   (${f.photos.length} photo${f.photos.length>1?"s":""} attached)\n`;
      }
      out+="\n";
    }
    return out.trim();
  };

  const analyze=async()=>{
    const addr=[basic.street,basic.city,basic.state,basic.zip].filter(Boolean).join(", ");
    if(!basic.inspectorName||!basic.license||!basic.street){showToast("Inspector name, license, and property address are required.","error");return;}
    if(completed===0){showToast("Record at least one item's condition before analyzing.","error");return;}
    setAnalyzing(true);
    try{
      const photos=[];
      for(const sec of sections){for(const it of sec.items){const f=fills[it.id];if(f?.photos?.length){for(const p of f.photos){if(p?.path)photos.push({path:p.path,section:sec.title,item:it.label,weight:it.weight,condition:f.condition||""});}}}}
      const res=await fetch("/api/analyze",{method:"POST",headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.token}`},body:JSON.stringify(withSharingConsent({mode:"analyze",inspectorName:basic.inspectorName,companyName:basic.company,licenseNo:basic.license,propertyAddress:addr,reportText:serialize(),yearBuilt:basic.yearBuilt||null,homeAge:basic.yearBuilt?(new Date().getFullYear()-Number(basic.yearBuilt)):null,propertyType:null,sqft:null,buyerEmail:basic.buyerEmail,sellerEmail:basic.sellerEmail,realtorEmail:basic.realtorEmail,photos},shareConsent))});
      const data=await res.json().catch(()=>({}));
      if(res.status===401){showToast("Session expired — sign in again.","error");return;}
      if(isAnalysisPaused(res,data)){showToast(data.message||ANALYSIS_PAUSED_MSG,"error");return;}
      if(!res.ok)throw new Error(data.error||data.message||"Analysis failed");
      // analyze returns { reportPublicId, status:"needs_review" } only; the report is reviewed before anything is shown.
      if(onAnalyzed)onAnalyzed(submissionFromResponse(data));
      try{localStorage.removeItem(AUTOSAVE_KEY);}catch{}
      setRestored(false);setLastSaved(null);
    }catch(e){showToast("Analysis failed: "+e.message,"error");}
    finally{setAnalyzing(false);}
  };

  const WeightTag=({w})=><span style={{...tag(TPL_WEIGHTS[w].c),fontSize:9.5,fontFamily:"monospace",fontWeight:700,letterSpacing:"0.06em",padding:"2px 6px"}}>{w.toUpperCase()}</span>;

  if(loading)return <div style={{textAlign:"center",padding:"60px 0"}}><Spinner lg/><p style={{color:C.dim,marginTop:14,fontSize:14}}>Loading your template…</p></div>;

  return (
    <div>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:12,flexWrap:"wrap",marginBottom:14}}>
        <div>
          <h1 style={{fontSize:26,fontWeight:800,color:"#fff",marginBottom:4}}>Inspection Template</h1>
          <p style={{color:C.dim,fontSize:13}}>Recommended standard · weighted · personalize and reuse on every inspection.</p>
        </div>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          <button style={{...bGhost,...(editMode?{borderColor:C.gold,color:C.gold}:{})}} onClick={()=>setEditMode(e=>!e)}>{editMode?"Done editing":"Edit template"}</button>
          <button style={bGhost} onClick={resetStandard}>↻ Reset</button>
          <button style={bGhost} disabled={saving} onClick={saveTemplate}>{saving?<><Spinner/> Saving…</>:"💾 Save my template"}</button>
        </div>
      </div>

      <div style={{...cardSm,display:"flex",gap:12,flexWrap:"wrap",alignItems:"center",justifyContent:"space-between",marginBottom:14}}>
        <div style={{display:"flex",alignItems:"center",gap:10,flexWrap:"wrap"}}>
          <span style={{fontSize:12.5,color:lastSaved?C.green:C.dim,display:"flex",alignItems:"center",gap:6}}>
            {lastSaved?<>✓ Auto-saved · {fmtTime(lastSaved)}</>:<>Auto-save on — your progress is kept on this device as you go</>}
          </span>
          {restored&&<span style={{...tag(C.blue),fontSize:10}}>Resumed in-progress draft</span>}
        </div>
        <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
          <button style={bGhost} onClick={saveDraft}>💾 Save draft</button>
          {drafts.length>0&&<button style={{...bGhost,...(showDrafts?{borderColor:C.gold,color:C.gold}:{})}} onClick={()=>setShowDrafts(s=>!s)}>📂 Saved drafts ({drafts.length})</button>}
          <button style={bGhost} onClick={startFresh}>✦ Start new</button>
        </div>
      </div>

      {showDrafts&&drafts.length>0&&<div style={{...card,marginBottom:14}}>
        <div style={{fontSize:12,fontWeight:700,color:C.gold,fontFamily:"monospace",letterSpacing:"0.05em",marginBottom:10}}>SAVED DRAFTS</div>
        <div style={{display:"flex",flexDirection:"column",gap:8}}>
          {drafts.map(d=>(
            <div key={d.id} style={{display:"flex",alignItems:"center",justifyContent:"space-between",gap:10,padding:"10px 12px",background:"#0a0a0a",borderRadius:8,border:"1px solid #242424"}}>
              <div style={{minWidth:0}}>
                <div style={{fontSize:13.5,fontWeight:600,color:C.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{d.name}</div>
                <div style={{fontSize:11,color:C.dim}}>Saved {fmtTime(d.savedAt)} · {countFills(d.fills)} item{countFills(d.fills)===1?"":"s"} recorded</div>
              </div>
              <div style={{display:"flex",gap:6,flexShrink:0}}>
                <button style={{...bGhost,padding:"6px 12px",fontSize:12}} onClick={()=>openDraft(d)}>Open</button>
                <button style={{...bGhost,padding:"6px 12px",fontSize:12,color:C.red,borderColor:"#e74c3c44"}} onClick={()=>deleteDraft(d.id)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      </div>}

      <div style={{...cardSm,display:"flex",gap:14,flexWrap:"wrap",alignItems:"center",marginBottom:14}}>
        {Object.keys(TPL_WEIGHTS).map(w=>(
          <div key={w} style={{display:"flex",alignItems:"center",gap:7,minWidth:230,flex:1}}>
            <WeightTag w={w}/><span style={{fontSize:11,color:C.dim}}>{TPL_WEIGHTS[w].blurb}</span>
          </div>
        ))}
        <div style={{fontSize:11,color:C.dim}}>★ = critical item every inspector should check</div>
      </div>

      <div style={{...card,marginBottom:14}}>
        <div style={{fontSize:12,fontWeight:700,color:C.gold,fontFamily:"monospace",letterSpacing:"0.05em",marginBottom:12}}>BASIC INFORMATION</div>
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(190px,1fr))",gap:12}}>
          <div><label style={lbl}>Inspector Name <span style={{color:C.red}}>*</span></label><input style={{...inp,...(basic.inspectorName?{}:{borderColor:"#e74c3c66"})}} value={basic.inspectorName} onChange={e=>setBf("inspectorName",e.target.value)} placeholder="Jane Inspector"/></div>
          <div><label style={lbl}>License # <span style={{color:C.red}}>*</span></label><input style={{...inp,...(basic.license?{}:{borderColor:"#e74c3c66"})}} value={basic.license} onChange={e=>setBf("license",e.target.value)} placeholder="TREC 12345"/></div>
          <div><label style={lbl}>Company</label><input style={inp} value={basic.company} onChange={e=>setBf("company",e.target.value)} placeholder="Acme Home Inspections"/></div>
          <div><label style={lbl}>Inspection Date</label><input type="date" style={inp} value={basic.date} onChange={e=>setBf("date",e.target.value)}/></div>
          <div><label style={lbl}>Street <span style={{color:C.red}}>*</span></label><input style={{...inp,...(basic.street?{}:{borderColor:"#e74c3c66"})}} value={basic.street} onChange={e=>setBf("street",e.target.value)} placeholder="123 Main St"/></div>
          <div><label style={lbl}>City</label><input style={inp} value={basic.city} onChange={e=>setBf("city",e.target.value)} placeholder="Austin"/></div>
          <div><label style={lbl}>State</label><input style={inp} value={basic.state} onChange={e=>setBf("state",e.target.value)} placeholder="TX"/></div>
          <div><label style={lbl}>ZIP</label><input style={inp} value={basic.zip} onChange={e=>setBf("zip",e.target.value)} placeholder="78701"/></div>
          <div><label style={lbl}>Client</label><input style={inp} value={basic.client} onChange={e=>setBf("client",e.target.value)} placeholder="Buyer name"/></div>
          <div><label style={lbl}>Year Built</label><input style={inp} value={basic.yearBuilt} onChange={e=>setBf("yearBuilt",e.target.value)} placeholder="2014"/></div>
          <div><label style={lbl}>Weather / Conditions</label><input style={inp} value={basic.weather} onChange={e=>setBf("weather",e.target.value)} placeholder="Clear, 72°F, dry"/></div>
          {PAYMENTS_ENABLED&&<>
          <div><label style={lbl}>Buyer email <span style={{color:C.faint}}>(photo access)</span></label><input style={inp} value={basic.buyerEmail} onChange={e=>setBf("buyerEmail",e.target.value)} placeholder="buyer@email.com"/></div>
          <div><label style={lbl}>Seller email <span style={{color:C.faint}}>(photo access)</span></label><input style={inp} value={basic.sellerEmail} onChange={e=>setBf("sellerEmail",e.target.value)} placeholder="seller@email.com"/></div>
          <div><label style={lbl}>Realtor email</label><input style={inp} value={basic.realtorEmail} onChange={e=>setBf("realtorEmail",e.target.value)} placeholder="realtor@email.com"/></div>
          </>}
        </div>
      </div>

      <div style={{...cardSm,display:"flex",gap:10,flexWrap:"wrap",marginBottom:14}}>
        {[[`${completed}/${allItems.length}`,"Items recorded",C.gold],[heavyDef,"Heavy deficiencies",C.red],[modDef,"Moderate deficiencies",C.gold],[lowDef,"Low deficiencies",C.green]].map(([n,l,c])=>(
          <div key={l} style={{flex:1,minWidth:110,textAlign:"center",padding:"8px 6px",background:"#0a0a0a",borderRadius:8,border:`1px solid #242424`}}>
            <div style={{fontSize:22,fontWeight:800,color:c,fontFamily:"monospace"}}>{n}</div>
            <div style={{fontSize:10,color:C.dim}}>{l}</div>
          </div>
        ))}
      </div>

      {sections.map(sec=>(
        <div key={sec.id} style={{...card,marginBottom:14}}>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:12,paddingBottom:10,borderBottom:`1px solid ${C.border}`}}>
            {editMode
              ? <input value={sec.title} onChange={e=>updateSection(sec.id,e.target.value)} style={{...inp,fontWeight:700,fontSize:15,flex:1}}/>
              : <div style={{fontSize:15,fontWeight:800,flex:1,color:"#fff"}}>{sec.title}</div>}
            {editMode&&<button style={{...bGhost,borderColor:`${C.red}55`,color:C.red,padding:"6px 9px"}} onClick={()=>removeSection(sec.id)}>🗑</button>}
          </div>
          {sec.items.map(item=>{
            const f=fills[item.id]||{};
            return (
              <div key={item.id} style={{padding:"10px 0",borderBottom:`1px solid ${C.surface2}`}}>
                {editMode?(
                  <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
                    <input value={item.label} onChange={e=>updateItem(sec.id,item.id,{label:e.target.value})} style={{...inp,flex:1,minWidth:180}}/>
                    <select value={item.weight} onChange={e=>updateItem(sec.id,item.id,{weight:e.target.value})} style={{...inp,width:"auto",color:TPL_WEIGHTS[item.weight].c,fontWeight:700}}>
                      {Object.keys(TPL_WEIGHTS).map(w=><option key={w} value={w}>{w}</option>)}
                    </select>
                    <button title="Toggle critical" style={{...bGhost,padding:"8px 10px",borderColor:item.critical?C.gold:C.border,color:item.critical?C.gold:C.faint}} onClick={()=>updateItem(sec.id,item.id,{critical:!item.critical})}>★</button>
                    <button style={{...bGhost,padding:"8px 10px",borderColor:`${C.red}55`,color:C.red}} onClick={()=>removeItem(sec.id,item.id)}>🗑</button>
                  </div>
                ):(
                  <>
                    <div style={{display:"flex",alignItems:"center",gap:7,flexWrap:"wrap",marginBottom:8}}>
                      {item.critical&&<span style={{color:C.gold}}>★</span>}
                      <span style={{fontSize:14,fontWeight:500}}>{item.label}</span>
                      <WeightTag w={item.weight}/>
                      {item.custom&&<span style={{fontSize:9,color:C.faint,fontFamily:"monospace"}}>CUSTOM</span>}
                    </div>
                    <div style={{display:"flex",gap:6,flexWrap:"wrap",marginBottom:8}}>
                      {TPL_CONDITIONS.map(cond=>{const active=f.condition===cond;return (
                        <button key={cond} onClick={()=>setFill(item.id,{condition:active?"":cond})} style={{fontSize:11,fontWeight:600,fontFamily:"inherit",cursor:"pointer",borderRadius:6,padding:"5px 10px",border:`1px solid ${active?TPL_CONDCOLOR[cond]:C.border}`,background:active?`${TPL_CONDCOLOR[cond]}1f`:"transparent",color:active?TPL_CONDCOLOR[cond]:C.dim}}>{cond}</button>
                      );})}
                    </div>
                    <textarea value={f.notes||""} onChange={e=>setFill(item.id,{notes:e.target.value})} placeholder="Observations, location, recommendation…" rows={f.notes?2:1} style={{...inp,resize:"vertical",marginBottom:8}}/>
                    <div style={{display:"flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
                      <label style={{...bGhost,cursor:uploadingId===item.id?"wait":"pointer",color:C.gold,borderColor:`${C.gold}55`,fontSize:12,padding:"6px 12px"}}>
                        {uploadingId===item.id?<><Spinner/> Uploading…</>:"📷 Add photo"}
                        <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" multiple style={{display:"none"}} disabled={uploadingId===item.id} onChange={e=>{addPhotos(item.id,e.target.files);e.target.value="";}}/>
                      </label>
                      {(f.photos||[]).map((p,i)=>(
                        <div key={i} style={{position:"relative"}}>
                          <img src={p.preview} alt="" style={{width:54,height:54,objectFit:"cover",borderRadius:6,border:`1px solid ${C.border}`}}/>
                          <button onClick={()=>removePhoto(item.id,i)} style={{position:"absolute",top:-6,right:-6,width:18,height:18,borderRadius:"50%",background:C.red,color:"#fff",border:"none",fontSize:11,cursor:"pointer",lineHeight:1}}>×</button>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            );
          })}
          {editMode&&<button style={{...bGhost,marginTop:10,color:C.gold,borderColor:`${C.gold}55`}} onClick={()=>addItem(sec.id)}>+ Add item to {sec.title||"section"}</button>}
        </div>
      ))}

      {editMode&&<button style={{...bGold,width:"100%",justifyContent:"center",marginBottom:14}} onClick={addSection}>+ Add a custom section</button>}

      {UPLOAD_SHARING_CONSENT_ENABLED&&<SharingConsentField checked={shareConsent} onChange={setShareConsent} idPrefix="tpl"/>}

      <div style={{position:"sticky",bottom:0,background:`${C.base}f2`,backdropFilter:"blur(8px)",borderTop:`1px solid ${C.border}`,padding:"12px 0",display:"flex",gap:12,alignItems:"center",justifyContent:"space-between",flexWrap:"wrap"}}>
        <span style={{fontSize:12,color:C.dim}}>{completed} of {allItems.length} items recorded{heavyDef>0?` · ${heavyDef} heavy deficienc${heavyDef===1?"y":"ies"}`:""}</span>
        <button style={{...bGold,opacity:analyzing?0.7:1}} disabled={analyzing} onClick={analyze}>{analyzing?<><Spinner/> Analyzing…</>:"Analyze this inspection →"}</button>
      </div>
    </div>
  );
}

// ── REPORT PHOTOS (access-controlled signed-URL gallery) ─────
function ReportPhotos({reportId,token}){
  const [state,setState]=useState({loading:true,photos:[],error:""});
  useEffect(()=>{
    let alive=true;
    if(!REPORT_PHOTOS_ENABLED||!isPublicReportId(reportId)){setState({loading:false,photos:[],error:""});return;}
    (async()=>{
      try{
        const res=await fetch("/api/template",{method:"POST",headers:{"Content-Type":"application/json","Authorization":`Bearer ${token}`},body:JSON.stringify({action:"get_photos",reportId})});
        const data=await res.json();
        if(!alive)return;
        if(res.status===403){setState({loading:false,photos:[],error:data.error||"Photos are restricted."});return;}
        if(!res.ok)throw new Error(data.error||"Could not load photos.");
        setState({loading:false,photos:data.photos||[],error:""});
      }catch(e){if(alive)setState({loading:false,photos:[],error:e.message});}
    })();
    return ()=>{alive=false;};
  },[reportId,token]);

  if(state.loading)return <div style={{textAlign:"center",padding:"40px 0"}}><Spinner lg/><p style={{color:C.dim,marginTop:12,fontSize:13}}>Loading photos…</p></div>;
  if(state.error)return <div style={{...card,textAlign:"center",color:C.dim}}>🔒 {state.error}</div>;
  if(!state.photos.length)return null;
  return (
    <div style={{display:"flex",flexDirection:"column",gap:14,animation:"fadeIn 0.2s ease"}}>
      <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fill,minmax(150px,1fr))",gap:12}}>
        {state.photos.map((p,i)=>(
          <a key={i} href={p.url} target="_blank" rel="noopener noreferrer" style={{textDecoration:"none"}}>
            <div style={{...cardSm,padding:8}}>
              <img src={p.url} alt={p.item||"inspection photo"} style={{width:"100%",height:130,objectFit:"cover",borderRadius:6,border:`1px solid ${C.border}`,display:"block"}}/>
              <div style={{marginTop:6,fontSize:11,color:C.text,fontWeight:600,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{p.item||"Photo"}</div>
              <div style={{fontSize:10,color:C.dim}}>{p.section}{p.condition?` · ${p.condition}`:""}</div>
            </div>
          </a>
        ))}
      </div>
      <p style={{fontSize:11,color:C.faint,textAlign:"center"}}>Private links, expire after an hour. Visible only to the agent and the buyer/seller on this report.</p>
    </div>
  );
}

// ── REPORT VIEW ──────────────────────────────────────────────
function ReportView({report,onSendEmails,emailSending,emailSent,onBack,token,allowPdf,analysisPaused}) {
  const a=(report&&report.analysis&&typeof report.analysis==="object")?report.analysis:{};
  const hasSummary=!!(a.summary&&String(a.summary).trim());
  const hasCompleteness=!!(completenessFacts(a)||technicalRigorFacts(a));
  const analysisEmpty=!hasSummary&&!hasCompleteness&&!(a.dealBreakers||[]).length&&!(a.notableIssues||[]).length&&!(a.minorObservations||[]).length&&!(a.strengths||[]).length&&!(a.concerns||[]).length;
  const [tab,setTab]=useState("overview");
  const [pdfExp,setPdfExp]=useState(false);

  const exportPDF=async()=>{
    if(!allowPdf)return;
    setPdfExp(true);
    try{
      // Validate data before attempting PDF
      if(!a || typeof a !== "object") throw new Error("No analysis data available for PDF export.");
      if(!a.summary && !(a.dealBreakers||[]).length && !completenessFacts(a)) throw new Error("Analysis incomplete — please re-analyze the report first.");

      const{jsPDF}=await import("jspdf");
      const doc=new jsPDF({orientation:"portrait",unit:"mm",format:"letter"});
      const W=215.9,m=18,cW=W-m*2;let y=0;
      const h2r=h=>{let x=h.replace("#","");if(x.length===3)x=x.split("").map(c=>c+c).join("");return[parseInt(x.slice(0,2),16),parseInt(x.slice(2,4),16),parseInt(x.slice(4,6),16)];};
      const sc=(hex,t="text")=>{const[r,g,b]=h2r(hex);t==="fill"?doc.setFillColor(r,g,b):t==="draw"?doc.setDrawColor(r,g,b):doc.setTextColor(r,g,b);};
      const ap=()=>{doc.addPage();y=m;};
      const cy=(n=12)=>{if(y+n>265)ap();};
      sc("#0e0e0e","fill");doc.rect(0,0,W,279.4,"F");
      sc("#C8A84B","fill");doc.rect(0,0,W,2,"F");
      y=50;doc.setFontSize(9);doc.setFont("helvetica","normal");sc("#C8A84B");
      doc.text("INSPECTORTRUST · INSPECTION REPORT ANALYSIS",W/2,y,{align:"center"});
      y=68;doc.setFontSize(22);doc.setFont("helvetica","bold");sc("#f0f0f0");
      const inspName="INSPECTION ANALYSIS";
      const nL=doc.splitTextToSize(inspName,cW);doc.text(nL,W/2,y,{align:"center"});y+=nL.length*10;
      const locLine=formatCityState(report)||"Location withheld";
      doc.setFontSize(11);sc("#C8A84B");doc.text(String(locLine),W/2,y+4,{align:"center"});
      const cf=completenessFacts(a);
      const tf=technicalRigorFacts(a);
      if(cf||tf){
        const cy2=152;
        sc("#1a1a1a","fill");sc("#C8A84B","draw");doc.setLineWidth(0.6);doc.roundedRect(W/2-70,cy2-16,140,32,3,3,"FD");
        doc.setFontSize(10);doc.setFont("helvetica","normal");sc("#ccc");
        const fact=cf?`${cf.missing} of ${cf.total} standard sections not addressed`:`${tf.missing} of ${tf.total} standard systems not tested`;
        doc.text(fact,W/2,cy2,{align:"center"});
      }
      sc("#111","fill");sc("#2a2a2a","draw");doc.setLineWidth(0.3);doc.roundedRect(m,185,cW,30,3,3,"FD");
      doc.setFontSize(8);sc("#888");
      doc.text("LOCATION",m+6,196);doc.text("DATE",m+6,204);
      sc("#ccc");doc.text(String(locLine),m+42,196);doc.text(String(report.date||new Date().toLocaleDateString()),m+42,204);
      doc.setFontSize(6);doc.setFont("helvetica","italic");sc("#333");
      doc.text(doc.splitTextToSize("DISCLAIMER: AI-generated analysis. Not a legal determination or official licensing board finding.",cW),W/2,252,{align:"center"});
      sc("#C8A84B","fill");doc.rect(0,277,W,2,"F");
      ap();
      const sh=title=>{cy(14);sc("#C8A84B","fill");doc.rect(m,y-4,3,10,"F");doc.setFontSize(8);doc.setFont("helvetica","bold");sc("#C8A84B");doc.text(title,m+6,y+3);y+=12;sc("#1e1e1e","draw");doc.setLineWidth(0.2);doc.line(m,y-2,W-m,y-2);y+=4;};
      doc.setFontSize(7);sc("#444");doc.text("INSPECTORTRUST",m,y);doc.text(String(report.date?`Report · ${report.date}`:"Report"),W-m,y,{align:"right"});
      sc("#C8A84B","fill");doc.rect(m,y+2,cW,0.4,"F");y+=10;
      sh("AI SUMMARY");doc.setFontSize(10);doc.setFont("helvetica","italic");sc("#aaa");
      const sL=doc.splitTextToSize(String(a.summary||"No summary available."),cW);doc.text(sL,m,y);y+=sL.length*5.5+8;
      if(a.dealBreakers?.length){sh("DEAL BREAKERS / MAJOR CONCERNS");a.dealBreakers.forEach(f=>{cy(10);sc("#e74c3c","fill");doc.rect(m,y-3,2.5,2.5,"F");doc.setFontSize(9);doc.setFont("helvetica","normal");sc("#ddd");const ls=doc.splitTextToSize(String(`${f.item||""}${f.recommendation?" — "+f.recommendation:""}`),cW-8);doc.text(ls,m+6,y);y+=ls.length*5+3;});y+=4;}
      if(a.notableIssues?.length){sh("NOTABLE ISSUES");a.notableIssues.forEach(f=>{cy(10);sc("#C8A84B","fill");doc.rect(m,y-3,2.5,2.5,"F");doc.setFontSize(9);doc.setFont("helvetica","normal");sc("#bbb");const ls=doc.splitTextToSize(String(f.item||""),cW-8);doc.text(ls,m+6,y);y+=ls.length*5+3;});}
      if(a.minorObservations?.length){sh("MINOR OBSERVATIONS");a.minorObservations.filter(f=>f.isCosmeticOverreach).forEach(f=>{cy(10);sc("#e74c3c","fill");doc.rect(m,y-3,2.5,2.5,"F");doc.setFontSize(9);doc.setFont("helvetica","normal");sc("#888");const ls=doc.splitTextToSize(String((f.item||"")+" [OVERREACH]"),cW-8);doc.text(ls,m+6,y);y+=ls.length*5+3;});}
      doc.save("InspectorTrust_Report.pdf");
    }catch(e){alert("PDF failed: "+e.message);}
    finally{setPdfExp(false);}
  };

  return (
    <main style={{maxWidth:960,margin:"0 auto",padding:"20px 16px 80px"}}>
      <button onClick={onBack} style={{background:"none",border:"none",color:C.dim,cursor:"pointer",fontSize:14,marginBottom:18,fontFamily:"inherit"}}>← Back to Registry</button>
      {analysisPaused&&<div style={{marginBottom:14}}><AnalysisPausedNotice/></div>}
      <div style={{...card,marginBottom:12}}>
        <div style={{display:"flex",flexWrap:"wrap",justifyContent:"space-between",alignItems:"flex-start",gap:14}}>
          <div style={{flex:1,minWidth:0}}>
            <h1 style={{fontSize:"clamp(18px,4vw,24px)",fontWeight:800,color:"#fff",letterSpacing:"-0.02em",marginBottom:4}}>{allowPdf?(present(report.inspectorName)||"Your inspection"):"Inspection analysis"}</h1>
            {locationLine(report,report.date||report.created_at,"Location withheld")&&<p style={{color:C.dim,fontSize:12,marginTop:3}}>📍 {locationLine(report,report.date||report.created_at,"Location withheld")}</p>}
          </div>
          <div style={{display:"flex",flexDirection:"column",alignItems:"flex-end",gap:8}}>
            
            {allowPdf&&hasSummary&&<button onClick={exportPDF} disabled={pdfExp} style={bGhost}>{pdfExp?<><Spinner/> Exporting...</>:"↓ PDF"}</button>}
          </div>
        </div>
        {hasCompleteness&&<div style={{marginTop:14,paddingTop:14,borderTop:`1px solid ${C.border}`}}><ReportCompletenessFlags analysis={a}/></div>}
      </div>

      {analysisEmpty&&!analysisPaused&&<div style={{...card,marginBottom:18,textAlign:"center"}}><p style={{color:C.dim,fontSize:14,lineHeight:1.6}}>Analysis is not available for this report yet.</p></div>}

      <div style={{display:"flex",borderBottom:`1px solid ${C.border}`,marginBottom:18,overflowX:"auto"}}>
        {["overview","findings","completeness",...(PAYMENTS_ENABLED?["emails"]:[]),...(REPORT_PHOTOS_ENABLED?["photos"]:[])].map(t=><button key={t} onClick={()=>setTab(t)} style={tabB(tab===t)}>{t.charAt(0).toUpperCase()+t.slice(1)}</button>)}
      </div>

      {tab==="photos"&&<ReportPhotos reportId={report.id} token={token}/>}
      {tab==="overview"&&<div style={{display:"flex",flexDirection:"column",gap:14,animation:"fadeIn 0.2s ease"}}>
        {a.homeAgeContext&&<div style={{background:"rgba(52,152,219,0.06)",border:"1px solid rgba(52,152,219,0.2)",borderRadius:10,padding:"10px 16px",display:"flex",alignItems:"center",gap:10,marginBottom:4}}><span style={{fontSize:16}}>🏠</span><p style={{fontSize:13,color:"#7fb3d3"}}>{a.homeAgeContext}</p></div>}
        {hasSummary&&<div style={card}><div style={cTitle}>AI Summary</div><p style={{fontSize:14,color:"#aaa",lineHeight:1.75}}>{a.summary}</p></div>}
        <div style={{display:"grid",gridTemplateColumns:"repeat(auto-fit,minmax(220px,1fr))",gap:14}}>
          <div style={card}><div style={{color:C.green,fontSize:11,fontFamily:"monospace",letterSpacing:"0.1em",marginBottom:10}}>✓ STRENGTHS</div>{(a.strengths||[]).map((s,i)=><div key={i} style={{display:"flex",gap:8,fontSize:13,color:"#aaa",marginBottom:7}}><span style={{color:C.green,flexShrink:0}}>+</span>{s}</div>)}</div>
          <div style={card}><div style={{color:C.red,fontSize:11,fontFamily:"monospace",letterSpacing:"0.1em",marginBottom:10}}>⚠ CONCERNS</div>{(a.concerns||[]).map((s,i)=><div key={i} style={{display:"flex",gap:8,fontSize:13,color:"#aaa",marginBottom:7}}><span style={{color:C.red,flexShrink:0}}>!</span>{s}</div>)}</div>
        </div>
        
        <div style={{background:"rgba(200,168,75,0.05)",border:"1px solid rgba(200,168,75,0.2)",borderRadius:10,padding:"14px 18px"}}><span style={{color:C.gold,fontWeight:700,marginRight:8}}>Recommendation:</span><span style={{fontSize:14,color:"#bbb"}}>{a.recommendation}</span></div>
      </div>}

      {tab==="findings"&&<div style={{display:"flex",flexDirection:"column",gap:18,animation:"fadeIn 0.2s ease"}}>
        {a.dealBreakers?.length>0&&<div>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}>
            <span style={{width:8,height:8,borderRadius:"50%",background:C.red,display:"inline-block"}}/>
            <h3 style={{fontSize:12,fontWeight:700,color:C.red,letterSpacing:"0.1em",textTransform:"uppercase"}}>Deal Breakers / Major Concerns</h3>
            
          </div>
          {a.dealBreakers.map((f,i)=><div key={i} style={{borderLeft:`2px solid ${C.red}`,background:"rgba(231,76,60,0.04)",borderRadius:"0 8px 8px 0",padding:"10px 14px",marginBottom:8}}><p style={{fontSize:14,fontWeight:600,color:"#fff",marginBottom:3}}>{f.item}</p>{f.recommendation&&<p style={{fontSize:12,color:C.muted}}>→ {f.recommendation}</p>}<span style={{...tag(C.red),fontSize:10,marginTop:5,display:"inline-block"}}>{f.severity}</span></div>)}
        </div>}
        {a.notableIssues?.length>0&&<div>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}>
            <span style={{width:8,height:8,borderRadius:"50%",background:C.gold,display:"inline-block"}}/>
            <h3 style={{fontSize:12,fontWeight:700,color:C.gold,letterSpacing:"0.1em",textTransform:"uppercase"}}>Notable Issues</h3>
          </div>
          {a.notableIssues.map((f,i)=><div key={i} style={{borderLeft:`2px solid ${C.gold}`,background:"rgba(200,168,75,0.04)",borderRadius:"0 8px 8px 0",padding:"10px 14px",marginBottom:8}}><p style={{fontSize:14,color:"#fff",marginBottom:f.recommendation?3:0}}>{f.item}</p>{f.recommendation&&<p style={{fontSize:12,color:C.muted}}>→ {f.recommendation}</p>}</div>)}
        </div>}
        {a.minorObservations?.length>0&&<div>
          <div style={{display:"flex",alignItems:"center",gap:8,marginBottom:10}}>
            <span style={{width:8,height:8,borderRadius:"50%",background:"#333",display:"inline-block"}}/>
            <h3 style={{fontSize:12,fontWeight:700,color:C.dim,letterSpacing:"0.1em",textTransform:"uppercase"}}>Minor Observations</h3>
            <span style={{fontSize:10,color:"#444"}}>— Watch for overreach</span>
          </div>
          {a.minorObservations.map((f,i)=><div key={i} style={{display:"flex",justifyContent:"space-between",alignItems:"flex-start",gap:10,borderLeft:`2px solid ${f.isCosmeticOverreach?"#e74c3c":"#2a2a2a"}`,background:"#0d0d0d",borderRadius:"0 8px 8px 0",padding:"8px 12px",marginBottom:6}}><p style={{fontSize:13,color:"#777"}}>{f.item}</p>{f.isCosmeticOverreach&&<span style={{...tag(C.red),fontSize:10,flexShrink:0}}>Overreach ⚑</span>}</div>)}
        </div>}
        {!a.dealBreakers?.length&&!a.notableIssues?.length&&!a.minorObservations?.length&&<div style={{...card,textAlign:"center",color:C.dim,fontSize:14}}>No structured findings available.</div>}
      </div>}

      {tab==="completeness"&&<div style={{display:"flex",flexDirection:"column",gap:14,animation:"fadeIn 0.2s ease"}}>
        {hasCompleteness
          ? <ReportCompletenessFlags analysis={a}/>
          : <div style={card}><p style={{color:C.dim,fontSize:14,lineHeight:1.6}}>Completeness counts are not available for this report.</p></div>}
      </div>}

      {PAYMENTS_ENABLED&&tab==="emails"&&<div style={{display:"flex",flexDirection:"column",gap:14,animation:"fadeIn 0.2s ease"}}>
        <p style={{color:C.dim,fontSize:13}}>AI-drafted emails. Each clearly separates deal breakers from cosmetic observations.</p>
        {[{role:"Buyer",key:"emailBuyer",addr:report.buyerEmail,icon:"🏠"},{role:"Seller",key:"emailSeller",addr:report.sellerEmail,icon:"💼"},{role:"Realtor",key:"emailRealtor",addr:report.realtorEmail,icon:"📋"}].map(e=>(
          <div key={e.key} style={card}>
            <div style={{display:"flex",alignItems:"center",gap:10,marginBottom:10}}><span style={{fontSize:18}}>{e.icon}</span><div><div style={{fontSize:14,fontWeight:700,color:"#fff"}}>To: {e.role}</div><div style={{fontSize:12,color:C.dim}}>{e.addr||"No email provided"}</div></div></div>
            <div style={{borderTop:`1px solid #1a1a1a`,paddingTop:10,fontSize:12,color:"#777",fontFamily:"monospace",lineHeight:1.75,whiteSpace:"pre-wrap"}}>{a[e.key]}</div>
          </div>
        ))}
        <button style={{...bGold,width:"100%",justifyContent:"center",opacity:emailSent||emailSending?0.5:1,cursor:emailSent||emailSending?"default":"pointer"}} onClick={()=>!emailSent&&!emailSending&&onSendEmails(report.id)} disabled={emailSending||emailSent}>
          {emailSent?"✓ Emails Dispatched":emailSending?<><Spinner/> Sending...</>:"Dispatch All Emails →"}
        </button>
      </div>}

    </main>
  );
}
