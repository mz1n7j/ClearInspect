import { useEffect, createElement as h, Fragment } from "react";

// SET AT GO-LIVE / PUSH TIME: Legal requires the effective date (and, at first
// publish, the "Last updated" date) to be the calendar day this page ships.
// The approved source draft used "December 4, 2026". Change this one constant
// before pushing the live page; both header date fields read from it.
export const PRIVACY_EFFECTIVE_DATE = "December 4, 2026";
// Analytics amendment (Legal, approved by Ryan): effective date stays December 4, 2026;
// "Last updated" is the date the amendment was published.
export const PRIVACY_LAST_UPDATED_DATE = "December 14, 2026";

export const PRIVACY_DOCUMENT_TITLE = "Privacy Policy — InspectorTrust";
export const DEFAULT_DOCUMENT_TITLE = "InspectorTrust — Home Inspection Transparency";

const BODY = "#aaaaaa";
const TEXT = "#e8e8e8";
const GOLD = "#C8A84B";

export function getPrivacyPolicyMarkdown() {
  return `# Inspector Trust Privacy Policy

**Product:** Inspector Trust (https://inspectortrust.com)  
**Operator:** Inspector Trust LLC ("Inspector Trust," "we," "us")  
**Effective date:** ${PRIVACY_EFFECTIVE_DATE}  
**Last updated:** ${PRIVACY_LAST_UPDATED_DATE}

## 1. Who we are

Inspector Trust is a Texas-first, U.S. home inspection accountability service. We operate the website at https://inspectortrust.com and related features (the "Service").

**Legal entity:** Inspector Trust LLC  
**Mailing address:** 2309 Lyla Ln., Leander, TX 78641  
**Privacy contact:** inspectortrustfeedback@gmail.com

This policy explains how we collect, use, share, retain, and protect information, and how you can make a request. It is meant to be read with our Terms of Service at https://inspectortrust.com/?view=terms. For privacy, correction, or takedown requests, email inspectortrustfeedback@gmail.com.

## 2. The rules that drive this policy

Two commitments come first.

**No personal data from an inspection report is made public.** That is a non-negotiable rule of the Service. A source realtor provided reports on the condition that nothing identifiable would be shown. We will not display, publish, search-enable, or license a report — or a score, summary, or statistic drawn from a report — in a form that reasonably identifies a person, a household, or a specific property.

**Original reports are not the same as what anyone can see.** We keep original reports in restricted, encrypted storage for as long as we operate the Service and have a continuing need for them, including to build and maintain a long-term, de-identified record of home inspection quality, to check our work, to generate analysis, or to handle a dispute, takedown, security issue, or legal request. That internal use is not a public display. We do not claim that personal data is stripped before any use at all. We do claim that personal data from a report is not made public, and that originals are not republished. How long we keep information, and how a deletion request is handled, is described in Sections 10 and 12.

## 3. Information we collect

The information we collect depends on how you use the Service. During free early access we may collect only some of the categories below.

### 3.1 Account and profile information

If you create an account or contact us, we may collect:

- Name, email address, and a password or other sign-in credential
- The role you select (for example, buyer, seller, inspector, or realtor)
- Messages you send us, and records of your privacy, correction, or takedown requests
- For inspectors or other professionals who choose to submit it: company name, professional license number, service area, and other profile information you provide

You must be at least 18 to create an account, as stated in our Terms.

### 3.2 Payment information

The Service is currently offered as free early access, and we do not collect payment-card information for early access. Some accounts that signed up before early access began have a paid plan. For those accounts, payments are processed by Stripe, which provides us with a limited confirmation such as payment status, the last four digits of a card, and a billing email. We do not store full card numbers.

### 3.3 Usage, device, and cookie information

When you use the Service, we may collect:

- Log and usage data, such as pages or features used, dates and times, browser and device type, referring URL, and IP address
- Approximate location derived from an IP address (for example, city or region), which we do not treat as a substitute for a street address
- Local storage and similar technologies, as described in Section 9

### 3.4 Inspection reports and related content

When someone uploads or otherwise provides an inspection report, we may receive:

- The original file (such as a PDF) and file metadata
- Information that commonly appears in reports, including names, street addresses and unit numbers, phone numbers, email addresses, signatures, license numbers, client or file identifiers, realtor or brokerage names and identifiers, photographs, and findings about a property
- Any fields, tags, or notes the uploader adds

This is often other people's information, not only the uploader's. We treat identifiable report content as personal data. Providing a report does not make that personal data public.

### 3.5 Information from other people or sources

We may receive reports or related information from a realtor, inspector, or other source under a written agreement. We still apply the public-display rule in Section 4. We will not treat a source's permission as a license to publish another person's personal data.

We may also receive property facts, such as year built or property type, from ATTOM, a property-data provider, when we look up an address in connection with a report.

### 3.6 Information we do not want

We do not ask for Social Security numbers, bank-account numbers, government identification numbers, or precise GPS coordinates. If an uploaded report happens to contain information of that kind, we will not display it, and we will treat it as sensitive.

## 4. Our report de-identification commitment

This section is the public standard for inspection reports.

**What "de-identified" means.** In this policy, de-identified data is data that cannot reasonably be linked to an identified or identifiable individual, or to a device linked to that individual, consistent with Texas Business and Commerce Code ch. 541. When we maintain or share de-identified data, we (1) take reasonable measures so the data cannot reasonably be associated with an individual, household, or specific property, (2) publicly commit not to re-identify it, as stated in Section 4.4, and (3) contractually prohibit recipients from re-identifying it, and require them to pass that obligation on.

### 4.1 What is never made public

We will not make public, and will not offer as a public or subscriber search result:

- Names of buyers, sellers, occupants, clients, or other private individuals
- Street addresses, unit numbers, or other location text that reasonably identifies a specific property
- Full five-digit ZIP Codes. If we show geography at all in a public or licensee-facing view, we will limit it to a city, a region, or the first three digits of a ZIP Code ("ZIP3")
- Phone numbers, email addresses, mailing addresses, signatures, and similar contact details
- Client file numbers or other identifiers that point to a person or a specific transaction
- Photographs from inspection reports, including photos of people, house numbers, mailboxes, or interiors or exteriors that could be recognized, and location or personal data in image metadata
- Original report files (we do not republish original PDFs)
- A combination of remaining details that would reasonably identify a person, household, or specific property

We do not offer search by street address.

If we publish aggregate statistics, we do not display a group that is small enough to identify a property or person. Our operating rule is to suppress groups with fewer than about ten underlying reports. That cutoff is a privacy control we have chosen. It is not a number required by a particular statute.

### 4.2 How originals are handled

Original reports and any identifiable extracts are kept in restricted, encrypted storage, with access limited by role and with access logging. They are accessible only to authorized staff, and to systems those staff use, who need them to:

- De-identify reports and perform quality assurance
- Generate de-identified analysis and maintain a long-term, de-identified record of home inspection quality
- Protect security and prevent abuse
- Handle correction, takedown, dispute, or legal requests
- Comply with law

Originals are never the public version of a report.

How long originals are kept, and how a request to delete personal data about you is handled, is described in Sections 10 and 12.

### 4.3 What we remove or block before public or licensee-facing display

Before any public or licensee-facing display, we remove or block the categories listed in Section 4.1. If we cannot reliably de-identify a field, photograph, or file, it is not displayed.

Dates, if shown at all in a public or licensee-facing view, are limited to the year — not the month and day, and not a full inspection date.

### 4.4 Public commitment not to re-identify de-identified data

To the extent we maintain or share de-identified data, we publicly commit to all of the following:

1. We take reasonable technical and organizational measures so the data cannot reasonably be linked to an identified or identifiable individual, household, or specific property, or to a device linked to that individual.
2. We will maintain and use that data only in de-identified form, without any reasonable means of re-identification.
3. We will not attempt to re-identify it, and we will not allow others to do so, except to test and improve our de-identification in a controlled setting or where the law requires us to do so.
4. We will contractually require recipients of de-identified data to meet the same standard, and to pass those obligations on to any further recipient.

This commitment is intended to align with Texas Business and Commerce Code § 541.106 (de-identified data under the Texas Data Privacy and Security Act) and, if relevant, the de-identified-data conditions in Texas Business and Commerce Code § 510.002 (Texas data broker law).

## 5. How we use information

We use the information we collect to:

- Provide, operate, maintain, and improve the Service
- Create and administer accounts, and authenticate users
- De-identify inspection reports and perform quality assurance
- Maintain a long-term, de-identified record of home inspection quality, including by retaining original reports in restricted, encrypted storage as described in Section 10
- Generate de-identified analysis, including automated opinions described in Section 6, when that feature is offered in a way that complies with this policy
- Respond to your requests, including privacy, correction, and takedown requests
- Protect the security and integrity of the Service, prevent fraud and abuse, and debug problems
- Comply with law, and with our Terms

## 6. How we use artificial intelligence

The Service uses automated systems to analyze inspection-report content. Those systems may generate scores, summaries, and similar outputs. As our Terms state, those outputs are automated, algorithmically generated opinions and commentary. They are not statements of fact, professional judgments, legal conclusions, accusations of wrongdoing, or determinations by any licensing board or government authority.

**AI provider.** We use Anthropic, a third-party AI service provider, to analyze report content.

**What may be sent to a provider.** We may send redacted report text or extracts to Anthropic so that it can return analysis to us. We do not send reports to a vendor in order for the vendor to post them publicly. Anthropic is a processor that may use the information only to provide its service to us, except as this policy expressly discloses.

**Fraud language.** We will not label a named inspector, in any public or customer-facing view, with "fraud," "fraud risk," or a similar accusation. Automated output is not a finding that a person committed fraud.

**Named scores.** We do not publish scores, grades, rankings, or risk labels about individual inspectors, and we will not publish a real inspector's name together with a score, grade, ranking, or bias label unless the inspector has a signed Inspector Agreement (or counsel has approved another verified public-record basis), the scoring method has been approved by a licensed attorney, and a dispute process is actually available. Until those conditions are met, public views are limited to de-identified, aggregate information, and any demonstration data is clearly labeled as fictional.

## 7. How we share information

We may share information in the following situations.

**Service providers (processors).** We use companies that host the Service, store data, provide authentication, provide AI analysis, send email, provide property data, provide security or logging, or, for any account that previously started a paid or trial plan, process payments. They are permitted to use the information only to provide their services to us, under contracts that require appropriate protection. Our current processors include:

- Vercel, which hosts the Service
- Supabase, which provides authentication, database, and file storage
- Anthropic, which provides AI analysis of report content
- Resend, which sends email on our behalf, such as password-reset and other service messages
- ATTOM, which provides property facts
- Stripe, which processes payments for accounts that previously started a paid or trial plan

**People you involve.** If you ask us to send or share a copy or summary with someone you designate, and that share is consistent with this policy, we may do so.

**Legal and safety.** We may share information if we believe it is reasonably necessary to comply with law, legal process, or a governmental request; to enforce our terms; or to protect the rights, property, or safety of Inspector Trust, our users, or the public.

**Business transfers.** If we are involved in a merger, acquisition, financing, or sale of assets, information may be transferred as part of that transaction, subject to appropriate protections and to this policy.

We do not sell personal data. We do not share personal data from inspection reports with the public.

## 8. Do we "sell" personal data?

We do not sell personal data, and we do not share personal data for targeted advertising.

Under the Texas Data Privacy and Security Act, a "sale of personal data" means the sharing, disclosing, or transferring of personal data for monetary or other valuable consideration by a controller to a third party, with listed exceptions (including disclosures to a processor). Texas Business and Commerce Code § 541.001(28). "Personal data" is information that is linked or reasonably linkable to an identified or identifiable individual. It does not include data that is truly de-identified. §§ 541.001(12), (19).

That means:

- Licensing genuinely de-identified, aggregate data, under the commitment and contracts in Section 4.4, is not a sale of personal data under that definition, because the data are not personal data. We do not currently license report data to data buyers.
- If a dataset can reasonably be linked to a person, a household, or a specific property — for example, a street address next to inspection findings, or a small set of details that points to one house — we will treat it as personal data. We will not include it in a data license. Licensing it for a fee or other valuable consideration would likely be a "sale" of personal data under Texas law, and possibly under other laws.

Even if we qualify as a "small business" and are not subject to most duties under the Texas Data Privacy and Security Act, Texas law still prohibits a small business from selling sensitive personal data without the consumer's prior consent. § 541.107. We will not sell sensitive personal data.

If our practices change in a way that would be a sale or a share of personal data, we will update this policy, offer any required opt-out, and obtain counsel review before proceeding.

## 9. Cookies and similar technologies

We use local storage in your browser to keep you signed in and to remember certain settings, such as a saved email on the sign-in page if you choose that option. We also load fonts from Google Fonts, which may receive your IP address and browser information when a page is displayed.

We use Vercel Web Analytics, provided by our hosting provider Vercel, to understand how the Service is used, such as which pages are visited and how visitors arrive. It does not use cookies, does not track you across other websites, and does not build advertising profiles. It records information such as the page visited, the referring site, browser, operating system, device type, and approximate country. Vercel uses a short-lived identifier derived from request data, which is reset daily, to count visits without identifying you. We do not use third-party advertising cookies or pixels for targeted advertising. If we add any other analytics or advertising tool, we will update this policy first and name the provider.

You can often control or delete cookies and local storage through your browser settings. Storage that is essential to operate the Service, such as keeping you signed in, may be required for some features to work.

## 10. How long we keep information

We keep different kinds of information for different periods. How long we keep a record depends on what it is and why we have it. The privacy rights described in Section 12, our takedown and correction process, and a legal or litigation hold can require us to delete, de-identify, hide, or keep information for a different period than the usual rule below.

**Original inspection reports and other identifiable report data.** We keep original reports, and other identifiable information taken from them, in restricted, encrypted storage for as long as we operate the Service and have a continuing need for them. That need includes building and maintaining a long-term, de-identified record of home inspection quality, performing quality assurance, generating analysis, operating security controls, and handling disputes, takedown or correction requests, or legal obligations. Originals are not shown publicly and are not republished. Access to an original file is limited to authorized staff, and to systems they use, who need it for those purposes. If you ask us to delete personal data about you, we handle that request as described in Section 12, including by deleting or irreversibly de-identifying your personal data in a report while keeping de-identified findings. A takedown or correction can also require us to hide, correct, or remove content. A legal or litigation hold can require us to keep material we would otherwise delete or de-identify. We do not claim that originals are never deleted, and we do not describe this retention as permanent.

**De-identified and aggregate data.** We keep de-identified and aggregate statistics, analytic data, and findings for as long as we operate the Service and have a continuing need for them, including to maintain a long-term, de-identified record of home inspection quality. "De-identified" has the meaning in Section 4. To the extent we maintain or share de-identified data, we take the measures and make the public and contractual commitments described in Section 4.4. We may review from time to time whether there is a continuing need to keep a particular dataset. We are not required to re-identify de-identified data in order to fulfill a request. § 541.106(b).

**Account and profile information.** While your account is open, and then for a reasonable period afterward — we expect up to 24 months after the account is closed — unless you request earlier deletion and no legal exception applies.

**Security and server logs.** Typically up to 12 months, unless we need them longer for an investigation or a legal obligation.

If you ask us to delete personal data, we will handle the request as described in Section 12, subject to legal exceptions. For example, we may keep a minimal record of a deletion request so that we do not restore the data by mistake.

## 11. Security

We use reasonable administrative, technical, and organizational measures designed to protect personal data, taking into account the volume and nature of the data we keep, including original reports retained in restricted storage. Those measures include encryption in transit and at rest, access limited by role, access logging, and keeping public, de-identified views separate from restricted originals. No method of transmission or storage is completely secure, and we cannot guarantee absolute security.

If a breach of system security involves "sensitive personal information" as Texas law defines that term, we will notify affected individuals, and where required the Office of the Texas Attorney General, as provided in Texas Business and Commerce Code § 521.053. Under that statute, notice to individuals is given without unreasonable delay and in any event no later than the 60th day after we determine that a breach occurred, except as the statute allows for law-enforcement delay or to determine the scope of the breach and restore the system. If 250 or more Texas residents are affected, we will report the breach to the Texas Attorney General as soon as practicable and no later than 30 days, as the statute and the Attorney General's reporting process require.

We may also notify affected users in other situations where we believe notice is appropriate, even if a particular statute does not require it.

## 12. Your privacy rights

### 12.1 How this section applies

The Texas Data Privacy and Security Act (Texas Business and Commerce Code ch. 541) gives certain rights to Texas residents acting in an individual or household context. The Act generally applies to a person that conducts business in Texas or produces a product or service consumed by Texas residents, processes or sells personal data, and is not a "small business" as defined by the U.S. Small Business Administration, except that small businesses are still prohibited from selling sensitive personal data without prior consent. §§ 541.002, 541.107.

We may currently qualify as a small business. That is not a formal legal determination. The applicable SBA size standard depends on industry classification under 13 C.F.R. § 121.201. As a matter of policy, we will reasonably honor the requests described below for users of the Service, including Texas residents, whether or not the Act currently requires us to do so. If we later become fully subject to the Act, or to another state privacy law, we will comply with that law and update this policy.

We do not currently believe we meet the thresholds to be a "business" under the California Consumer Privacy Act, as amended by the CPRA. In general, those thresholds are annual gross revenue above $26,625,000 (the amount in effect as of January 1, 2025, and still in effect in 2026 pending the next odd-year adjustment), or buying, selling, or sharing the personal information of 100,000 or more consumers or households, or deriving 50 percent or more of annual revenue from selling or sharing consumers' personal information. California Civil Code § 1798.140(d); California Privacy Protection Agency threshold adjustment effective January 1, 2025. If that changes, we will update this policy and honor applicable California rights.

### 12.2 Rights you may request

Subject to verification and to limits in applicable law, you may request that we:

1. Confirm whether we are processing your personal data and give you access to it
2. Correct inaccuracies in your personal data, taking into account the nature of the data and our purposes for processing it
3. Delete personal data we have that you provided or that we obtained about you
4. If the data are available in a digital format, provide a copy of the personal data you previously provided to us, in a portable and, to the extent technically feasible, readily usable format
5. Opt out of the processing of your personal data for (a) targeted advertising, (b) the sale of personal data, or (c) profiling in furtherance of a decision that produces a legal or similarly significant effect concerning you (for example, a decision about housing, insurance, or lending)

These rights follow the structure of Texas Business and Commerce Code § 541.051. We do not currently sell personal data, engage in targeted advertising, or use personal data from the Service to make legal or similarly significant decisions about individuals. Scores and report analysis, if offered, are informational opinions. We do not use them to approve or deny housing, credit, insurance, or employment. See Section 15.

### 12.3 How to submit a request

Email inspectortrustfeedback@gmail.com with the subject line "Privacy Request." Tell us which right you want to exercise and enough information for us to locate your data (for example, the email address on your account).

You do not need to create a new account only to make a request. § 541.055.

We may need to verify that you are the person who is entitled to make the request. If we cannot verify it with commercially reasonable efforts, we may ask for additional information or decline to act. § 541.052(e).

### 12.4 Timing and cost

We will respond without undue delay, and no later than 45 days after we receive the request. We may extend the response period once by 45 days when reasonably necessary, taking into account the complexity and number of requests, and we will tell you the reason for the extension within the first 45 days. § 541.052(b)–(c).

We will provide this information free of charge at least twice per consumer per year. If a request is manifestly unfounded, excessive, or repetitive, we may charge a reasonable fee or decline to act. § 541.052(d).

### 12.5 Appeals

If we decline to take action on your request, we will tell you why, within the time period above, and how to appeal. To appeal, email inspectortrustfeedback@gmail.com with the subject line "Privacy Appeal," and include the date of our decision and why you believe it was wrong.

We will tell you in writing what we have done, or not done, in response to the appeal no later than 60 days after we receive it, including an explanation of our reasons. § 541.053.

If we deny your appeal, we will also provide the online mechanism through which you may submit a complaint to the Texas Attorney General, as required by § 541.053(d) and described in § 541.152. Those resources are:

- Texas Attorney General, Texas Data Privacy and Security Act: https://www.texasattorneygeneral.gov/consumer-protection/file-consumer-complaint/consumer-privacy-rights/texas-data-privacy-and-security-act
- Texas Attorney General consumer complaint portal: https://consumerprotection.texasattorneygeneral.gov/consumercomplaintportal/s/

### 12.6 Authorized agents and limits

You may use an authorized agent if we can verify both the agent's authority and your identity, as permitted by law.

We are not required to re-identify de-identified data in order to fulfill a request. § 541.106(b). We may retain information as the law allows — for example, to complete a transaction, detect security incidents, or comply with a legal obligation.

**Deletion requests and inspection reports.** A request to delete personal data about you does not automatically mean we erase every inspection finding. If we hold a report that contains your personal data, we will, within the time period in Section 12.4 and subject to the limits the law allows, delete or irreversibly de-identify your personal data in that report, while keeping de-identified findings and aggregate statistics. Takedown and correction remain available under Section 13. If a litigation or other legal hold applies, we may keep information we would otherwise delete or de-identify, to the extent the law allows, with access restricted. We may also keep a minimal record of a deletion request so that we do not restore the data by mistake.

## 13. Inspectors and other people named in reports

If you are a home inspector, realtor, buyer, seller, occupant, or any other person who believes that your personal data from a report is visible or searchable, or that information about you on the Service is inaccurate, incomplete, or should be taken down, you may submit a request.

Email inspectortrustfeedback@gmail.com with the subject line "Correction or Takedown."

Please include:

- A link or screenshot showing where you saw the content
- What you want corrected or removed
- Enough information for us to verify that you are the person affected (for an inspector, a license number and a way to reach you; for an account holder, the email on the account)

Do not send a full unredacted report over ordinary email if you can avoid it. If you must send a document that still contains personal data, tell us in the message so we can handle it carefully.

If the request concerns personal data that appears to be public, or a score or statement about a named person, we will provisionally hide or restrict the disputed public content while we review. We may correct or remove content, add a clarification, or explain why we declined.

## 14. Children

The Service is not directed to children under 13, and our Terms require users to be at least 18. We do not knowingly collect personal data from children under 13. If you believe a child has provided us personal data, contact inspectortrustfeedback@gmail.com, and we will delete it. See the Children's Online Privacy Protection Act, 15 U.S.C. §§ 6501–6506.

## 15. We are not a consumer reporting agency

Inspector Trust is not a consumer reporting agency, and the Service does not provide "consumer reports" under the Fair Credit Reporting Act, 15 U.S.C. § 1681 et seq. You may not use the Service, any score or ranking, or any data we provide to make decisions about a person's credit, insurance, employment, tenant screening, or other eligibility purposes covered by that Act.

## 16. Payments and subscriptions

The Service is currently offered as free early access. Accounts with an existing paid plan are billed through Stripe and can cancel from their account. If we introduce new paid plans, we will update this policy and the Terms before collecting payment.

## 17. Email and other messages

If you have an account or you otherwise give us your email address, we may send you service messages about security, your account, and your requests. We may also send occasional emails about the Service to inspectors and real estate professionals at business contact addresses. Every such email will identify us and include a way to opt out, and we will honor opt-outs promptly.

We will not collect email addresses from the text of an inspection report and email those people. If a user enters another person's email address and asks us to send them a report summary, we send that message on the user's instruction, and the user is responsible for having permission to share it.

## 18. Changes to this policy

We may update this policy from time to time. We will post the updated policy on this page and revise the "Last updated" date. If a change is material, we will give additional notice that is reasonable under the circumstances, such as a notice on the Service or an email to account holders. The updated policy applies to information we already have, except where we say otherwise or where law requires a different approach.

## 19. How to contact us

Questions about this policy, privacy requests, and correction or takedown requests may be sent to:

**Inspector Trust LLC**  
2309 Lyla Ln.  
Leander, TX 78641  
Email: inspectortrustfeedback@gmail.com  
Site: https://inspectortrust.com
`;
}

function inlineChildren(text) {
  const re = /(\*\*[^*]+\*\*|https:\/\/[^\s]+|[\w.+-]+@[\w-]+\.[\w.]+)/g;
  const out = [];
  let last = 0;
  let m;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("**") && tok.endsWith("**")) {
      out.push(h("strong", { key: `b-${m.index}` }, tok.slice(2, -2)));
    } else {
      // Sentence punctuation after a URL or email is text, not part of the link.
      const link = tok.replace(/[.,;:)]+$/, "");
      const trailing = tok.slice(link.length);
      if (link.startsWith("https://")) {
        out.push(h("a", { key: `u-${m.index}`, href: link, target: "_blank", rel: "noopener noreferrer", style: { color: GOLD } }, link));
      } else {
        out.push(h("a", { key: `e-${m.index}`, href: `mailto:${link}`, style: { color: GOLD } }, link));
      }
      if (trailing) out.push(trailing);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function parsePrivacyPolicyBlocks(md) {
  const lines = md.replace(/\n$/, "").split("\n");
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line === "") { i += 1; continue; }
    if (line.startsWith("### ")) { blocks.push({ type: "h3", text: line.slice(4) }); i += 1; continue; }
    if (line.startsWith("## ")) { blocks.push({ type: "h2", text: line.slice(3) }); i += 1; continue; }
    if (line.startsWith("# ")) { blocks.push({ type: "h1", text: line.slice(2) }); i += 1; continue; }
    if (/^- /.test(line)) {
      const items = [];
      while (i < lines.length && /^- /.test(lines[i])) {
        items.push(lines[i].slice(2));
        i += 1;
      }
      blocks.push({ type: "ul", items });
      continue;
    }
    if (/^\d+\. /.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\. /.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\. /, ""));
        i += 1;
      }
      blocks.push({ type: "ol", items });
      continue;
    }
    const para = [];
    while (
      i < lines.length &&
      lines[i] !== "" &&
      !lines[i].startsWith("#") &&
      !/^- /.test(lines[i]) &&
      !/^\d+\. /.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push({ type: "p", lines: para });
  }
  return blocks;
}

function paragraphChildren(paraLines) {
  const out = [];
  paraLines.forEach((line, idx) => {
    const hard = /  $/.test(line);
    const text = hard ? line.slice(0, -2) : line;
    out.push(h(Fragment, { key: `l-${idx}` }, inlineChildren(text)));
    if (idx < paraLines.length - 1 && hard) out.push(h("br", { key: `br-${idx}` }));
    else if (idx < paraLines.length - 1) out.push(" ");
  });
  return out;
}

const h1Style = { fontSize: 26, fontWeight: 800, color: TEXT, letterSpacing: "-0.02em", marginBottom: 12 };
const h2Style = { fontSize: 18, fontWeight: 800, color: TEXT, letterSpacing: "-0.02em", marginTop: 28, marginBottom: 10 };
const h3Style = { fontSize: 15, fontWeight: 700, color: TEXT, marginTop: 20, marginBottom: 8 };
const pStyle = { color: BODY, fontSize: 13, lineHeight: 1.75, marginBottom: 12 };
const listStyle = { color: BODY, fontSize: 13, lineHeight: 1.75, margin: "0 0 12px", paddingLeft: 22 };

export function PrivacyPolicyBlocks({ markdown }) {
  const blocks = parsePrivacyPolicyBlocks(markdown);
  return blocks.map((b, i) => {
    if (b.type === "h1") return h("h1", { key: i, style: h1Style }, b.text);
    if (b.type === "h2") return h("h2", { key: i, style: h2Style }, b.text);
    if (b.type === "h3") return h("h3", { key: i, style: h3Style }, b.text);
    if (b.type === "ul") {
      return h("ul", { key: i, style: listStyle }, b.items.map((item, j) => h("li", { key: j, style: { marginBottom: 6 } }, inlineChildren(item))));
    }
    if (b.type === "ol") {
      return h("ol", { key: i, style: listStyle }, b.items.map((item, j) => h("li", { key: j, style: { marginBottom: 6 } }, inlineChildren(item))));
    }
    return h("p", { key: i, style: pStyle }, paragraphChildren(b.lines));
  });
}

export default function PrivacyPolicy() {
  useEffect(() => {
    const previous = document.title;
    document.title = PRIVACY_DOCUMENT_TITLE;
    return () => { document.title = previous || DEFAULT_DOCUMENT_TITLE; };
  }, []);

  return h(
    "article",
    { style: { maxWidth: 760, margin: "0 auto" } },
    h(PrivacyPolicyBlocks, { markdown: getPrivacyPolicyMarkdown() })
  );
}
