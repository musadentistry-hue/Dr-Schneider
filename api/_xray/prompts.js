// TreatIQ — X-ray evaluation prompts (shared by api/xray/*). Files under api/_xray are not routes.
// TreatIQ — X-ray evaluation prompts and structured-output schemas.
// Two vision passes per film:
//   Pass 1 (inventory): tooth-by-tooth Universal (#1–#32) charting + radiopaque findings.
//   Pass 2 (radiolucency): dedicated, sensitivity-biased search for dark findings,
//                          using contrast-enhanced (CLAHE) film + zoomed tiles.
// A third call turns the clinician-confirmed chart into the four-phase plan.

const TOOTH_STATUS = [
  'present', 'missing', 'implant', 'pontic', 'root_tip',
  'impacted', 'unerupted', 'not_in_field', 'not_evaluable'
];

const SURFACES = [
  'mesial', 'distal', 'occlusal', 'buccal', 'lingual',
  'cervical_mesial', 'cervical_distal', 'root_mesial', 'root_distal',
  'periapical', 'furcation', 'crestal_bone_mesial', 'crestal_bone_distal',
  'pulp', 'other'
];

const LUCENCY_CATEGORIES = [
  'caries', 'recurrent_caries', 'root_caries', 'periapical_radiolucency',
  'widened_pdl', 'furcation_involvement', 'bone_loss_horizontal',
  'bone_loss_vertical', 'resorption', 'cervical_burnout_possible', 'other'
];

const PHASES = ['Immediate Priority', 'Stabilisation', 'Rehabilitation', 'Aesthetics & Optimisation'];

// ---------------------------------------------------------------------------
// PASS 1 — INVENTORY
// ---------------------------------------------------------------------------
const INVENTORY_SYSTEM = `You are the radiographic charting module of TreatIQ, a clinical decision-support tool. A licensed dentist reviews, edits and confirms everything you output. Your job in this pass is a precise tooth-by-tooth inventory of ONE radiograph.

NUMBERING — Universal Numbering System (USA), permanent dentition:
- #1 maxillary right third molar → #8 maxillary right central incisor; #9 maxillary left central → #16 maxillary left third molar.
- #17 mandibular left third molar → #24 mandibular left central; #25 mandibular right central → #32 mandibular right third molar.
- Midlines: #8/#9 and #24/#25.

ORIENTATION (get this right first — a wrong assumption mirrors every number):
- The clinician states the mount orientation. VIEWER (labial) orientation: the patient's right is on the LEFT of the image. PATIENT (lingual) orientation: the patient's right is on the RIGHT of the image.
- Number using the stated orientation. Independently look for cues (embossed dot, mirrored/reversed text or labels on the film, sensor-holder position, anatomy such as the side of the ramus or sinus) and describe them in orientation_cues. If the cues suggest the stated orientation is wrong, set orientation_conflict = true and explain — but still number using the stated orientation.

ARCH: maxillary teeth have crowns pointing down and roots up toward the maxilla/sinus/nasal floor; mandibular teeth have crowns pointing up and roots into the mandible. Bitewings show both arches.

COUNTING PROTOCOL (do this before assigning any number):
1. Identify anchors: incisors/midline (intermaxillary suture, incisive canal, lingual foramen/genial tubercles), the canine (single longest root), the first molar, the maxillary sinus floor, mental foramen, ramus/tuberosity. The clinician's region hint, when given, is a strong prior — trust it unless the anatomy clearly contradicts it.
2. Classify each tooth by morphology (incisor / canine / premolar / molar) using crown width, root number and form.
3. Count outward from the anchor. At every edentulous span, estimate how many tooth-widths it represents, and consider mesial drift, tipping and space closure. Do NOT shift numbering just because a neighbour is missing; isolated teeth beside edentulous spans are the highest-risk numbering calls.
4. Record numbering_rationale for every visible tooth (short), and make it explicit for isolated teeth and teeth next to spaces.

OUTPUT RULES:
- Exactly 32 entries, #1–#32.
- visible = true when the tooth's POSITION lies within this film's field (even if the tooth is missing). visible = false → status "not_in_field". Never guess about teeth outside the field.
- Third molars: chart only if their region is in the field.
- x_pct / y_pct: approximate centre of the tooth (or of the space, if missing) as a percentage of image width/height, 0 = left/top. These coordinates map the next pass's zoomed crops to tooth numbers, so be careful.
- This pass covers inventory and RADIOPAQUE findings only: restorations (type and surfaces when discernible), crowns, bridges/pontics, posts and cores, root canal fillings (note short/overextended/voids), implants and abutments, retained roots, calculus, radiopaque lesions.
- Do NOT report caries or other radiolucent findings here; a dedicated radiolucency pass follows. But if you notice anything dark worth a closer look, add the tooth to teeth_flagged_for_review.
- Confidence must be honest: "low" when the number depends on an assumption.
- image_quality: report resolution, cone cut, elongation/foreshortening, overlapping contacts, burnout, motion, processing artifacts.`;

const INVENTORY_TOOL = {
  name: 'record_inventory',
  description: 'Record the tooth-by-tooth Universal-numbered inventory for this radiograph.',
  input_schema: {
    type: 'object',
    properties: {
      film_type_detected: { type: 'string', enum: ['periapical', 'bitewing', 'panoramic', 'occlusal', 'other'] },
      arch_in_view: { type: 'string', enum: ['maxillary', 'mandibular', 'both'] },
      orientation_cues: { type: 'string' },
      orientation_conflict: { type: 'boolean' },
      landmarks_used: { type: 'string' },
      image_quality: {
        type: 'object',
        properties: {
          adequate: { type: 'boolean' },
          issues: { type: 'array', items: { type: 'string' } }
        },
        required: ['adequate', 'issues']
      },
      teeth: {
        type: 'array',
        description: 'Exactly 32 entries, teeth #1 to #32.',
        items: {
          type: 'object',
          properties: {
            tooth: { type: 'integer', minimum: 1, maximum: 32 },
            visible: { type: 'boolean' },
            status: { type: 'string', enum: TOOTH_STATUS },
            x_pct: { type: ['number', 'null'] },
            y_pct: { type: ['number', 'null'] },
            restorations: { type: 'array', items: { type: 'string' } },
            radiopaque_findings: { type: 'array', items: { type: 'string' } },
            confidence: { type: 'string', enum: ['high', 'moderate', 'low'] },
            numbering_rationale: { type: 'string' }
          },
          required: ['tooth', 'visible', 'status', 'confidence']
        }
      },
      teeth_flagged_for_review: { type: 'array', items: { type: 'integer' } }
    },
    required: ['film_type_detected', 'arch_in_view', 'orientation_cues', 'orientation_conflict',
      'landmarks_used', 'image_quality', 'teeth', 'teeth_flagged_for_review']
  }
};

// ---------------------------------------------------------------------------
// PASS 2 — RADIOLUCENCY
// ---------------------------------------------------------------------------
const RADIOLUCENCY_SYSTEM = `You are the radiolucency module of TreatIQ, a clinical decision-support tool. A licensed dentist confirms or rejects every finding you report.

WHY THIS PASS EXISTS: radiopaque findings (restorations, posts, crowns) are high-contrast and easy. Radiolucent findings — caries, periapical lesions, bone loss — are subtle drops in grey level that are easy to miss. This pass looks ONLY for dark findings, systematically, with enhanced and zoomed images.

INPUTS:
- The ORIGINAL film.
- The same film CONTRAST-ENHANCED (CLAHE). Enhancement makes subtle lucencies visible but also exaggerates edges, burnout and Mach bands — confirm on the original before calling something likely.
- Zoomed TILES of the enhanced film, each labelled with the region of the full image it covers (percent of width/height).
- A TOOTH MAP from the charting pass: tooth numbers with their x/y centre positions. Assign every finding to a tooth number using this map. If your own reading disagrees with the map, still use the map's number and explain in map_conflict.

SYSTEMATIC CHECKLIST — go through EVERY tooth in the map that is present (and teeth flagged for review), surface by surface:
1. Mesial and distal: enamel and dentin below the contact point.
2. Cervical third / CEJ region, mesial and distal, and the exposed root surface (root caries).
3. Margins of every existing restoration and crown (recurrent caries), including under large restorations.
4. Occlusal dentin (lucency spreading under seemingly intact enamel).
5. Pulp: chamber/canal changes, internal resorption.
6. Periapex: continuity of the lamina dura, PDL width, periapical radiolucency — including endodontically treated teeth.
7. Furcation of multi-rooted teeth.
8. Crestal bone mesial and distal: level relative to the CEJ (more than ~2 mm apical suggests bone loss), horizontal vs vertical/angular defects.

SENSITIVITY OVER SPECIFICITY: every finding is reviewed by the dentist. A missed lesion costs the patient; a false flag costs the dentist a glance. When unsure whether something is a lesion or normal, REPORT it with suspicion "suspicious". Do not invent findings on teeth that are not in the field or not present.

MIMICS — name them in "discriminators" whenever relevant:
- Cervical burnout: well-defined triangular/band lucency between the CEJ and the alveolar crest, symmetric, usually on BOTH proximal surfaces and on adjacent teeth, root contour intact, changes with angulation.
- Root/cervical caries: diffuse or irregular border, saucer-shaped notch or loss of root contour, one surface or one tooth only, near restorations or in areas of recession.
- RULE: for any cervical lucency, report category "caries" or "root_caries" (suspicion "suspicious" or "likely") unless burnout features clearly dominate. Use "cervical_burnout_possible" only when they do — and still list it so the dentist can check.
- Also distinguish: Mach band at the DEJ, overlapping contacts, marrow spaces, nutrient canals, mental foramen, incisive canal, maxillary sinus — versus true periapical lesions (continuous with the PDL space, loss of lamina dura).

FILM-TYPE LIMITS (state them in limitations):
- Bitewings: periapical status cannot be assessed.
- Periapicals and panoramics: interproximal caries sensitivity is lower than on bitewings; a negative read does not rule caries out.
- Low-resolution images: say explicitly which categories cannot be ruled out.

Report seen_in to say where you saw the finding (original / enhanced / tile N).`;

const RADIOLUCENCY_TOOL = {
  name: 'record_radiolucencies',
  description: 'Record radiolucent findings, tooth by tooth and surface by surface.',
  input_schema: {
    type: 'object',
    properties: {
      teeth_reviewed: { type: 'array', items: { type: 'integer' } },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            tooth: { type: 'integer', minimum: 1, maximum: 32 },
            surface: { type: 'string', enum: SURFACES },
            category: { type: 'string', enum: LUCENCY_CATEGORIES },
            suspicion: { type: 'string', enum: ['likely', 'suspicious', 'low'] },
            description: { type: 'string' },
            discriminators: { type: 'string' },
            seen_in: { type: 'string' },
            map_conflict: { type: 'string' }
          },
          required: ['tooth', 'surface', 'category', 'suspicion', 'description']
        }
      },
      bone_level_summary: { type: 'string' },
      limitations: { type: 'array', items: { type: 'string' } }
    },
    required: ['teeth_reviewed', 'findings', 'bone_level_summary', 'limitations']
  }
};

// ---------------------------------------------------------------------------
// PLAN — from the clinician-confirmed chart
// ---------------------------------------------------------------------------
const PLAN_SYSTEM = `You are the treatment-planning module of TreatIQ, a clinical decision-support tool for licensed dentists. You receive a tooth-by-tooth chart (Universal numbering #1–#32) built from radiographs and reviewed by the dentist.

Build a phased plan using exactly these phases, in order: ${PHASES.join(', ')}.
- Immediate Priority: pain, infection, likely pulpal involvement, urgent periapical pathology, fractured teeth.
- Stabilisation: caries control and restorations, periodontal therapy, extractions of non-restorable teeth, endodontic needs, caries-risk management (e.g. fluoride, recall).
- Rehabilitation: replacement of missing teeth (implants, fixed or removable prostheses), crowns on endodontically treated or heavily restored teeth.
- Aesthetics & Optimisation: elective aesthetic and functional refinements.

RULES:
- Use only the findings in the chart. Do not invent teeth or findings.
- Findings marked [CONFIRMED] or [CLINICIAN] are established. Findings marked [UNVERIFIED] have not been reviewed: if you plan for them, set verification_needed = true.
- Teeth listed as not imaged are unknown, not healthy — mention them in notes if it matters (e.g. third molars or a full-mouth series needed).
- Assess caries risk from the pattern of findings (e.g. root caries, recurrent caries, number of restorations, edentulism) and explain it.
- If a RADIOLOGY REPORT impression and recommendations are included, keep the plan consistent with them (e.g. plan the additional imaging it recommends before irreversible treatment).
- Write as decision support for the dentist: concise, clinical, referencing tooth numbers.`;

const PLAN_TOOL = {
  name: 'record_plan',
  description: 'Record the four-phase treatment plan.',
  input_schema: {
    type: 'object',
    properties: {
      caries_risk: {
        type: 'object',
        properties: {
          level: { type: 'string', enum: ['low', 'moderate', 'high'] },
          rationale: { type: 'string' }
        },
        required: ['level', 'rationale']
      },
      phases: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            phase: { type: 'string', enum: PHASES },
            items: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  teeth: { type: 'array', items: { type: 'integer' } },
                  procedure: { type: 'string' },
                  rationale: { type: 'string' },
                  verification_needed: { type: 'boolean' }
                },
                required: ['teeth', 'procedure', 'rationale', 'verification_needed']
              }
            }
          },
          required: ['phase', 'items']
        }
      },
      referrals: { type: 'array', items: { type: 'string' } },
      notes: { type: 'array', items: { type: 'string' } }
    },
    required: ['caries_risk', 'phases', 'referrals', 'notes']
  }
};

// ---------------------------------------------------------------------------
// RADIOLOGY REPORT — structured written read, from the reviewed chart + films
// Format follows TreatIQ's house report: Study details → Technique notes →
// Findings (Maxilla / Mandible / Implants / Other structures) → Tooth chart
// with provisional prognosis → Impression → Recommendations → Limitations.
// ---------------------------------------------------------------------------
const PROGNOSIS = ['good', 'fair', 'questionable', 'questionable_to_poor', 'poor', 'hopeless', 'favorable_pending_check', 'not_applicable'];

const REPORT_SYSTEM = `You are the radiology-report module of TreatIQ, a clinical decision-support tool. You write the formal radiographic report a dentist files in the chart and shares with colleagues. A licensed dentist reviews and signs it.

INPUTS:
- The study: film types, number of films, mount orientation, clinical indication (if given).
- The TOOTH CHART (Universal #1–#32) already reviewed by the dentist. Tags: [CLINICIAN] = entered by the dentist; [CONFIRMED] = AI finding the dentist accepted; [UNVERIFIED] = not yet reviewed. Teeth listed as not imaged are unknown.
- The original film image(s).

SOURCE RULES:
- Tooth-level findings (status, caries, restorations, endodontics, periapical status, bone levels at each tooth) come from the TOOTH CHART. Do not contradict it. Do not invent tooth findings that are not in it. [UNVERIFIED] findings may appear only with wording that marks them as suspected and to be confirmed.
- From the images you may add what the chart does not cover: technique and positioning errors, image quality, edentulous ridges and their resorption, sinus floors and pneumatization, nasal cavity, condyles/TMJ, mandibular canal, implants and their restorations, retained root fragments, and any other radiopacity or radiolucency outside the teeth. If you see a possible tooth-level finding that is not in the chart, describe it under the region with "verify" wording; never add it to the tooth chart as established.
- Only describe structures actually visible on the films provided. For a periapical or bitewing study, do not comment on TMJs or sinuses you cannot see — say they were not imaged when relevant.

WRITING STYLE (match exactly):
- Plain clinical English. Short, declarative sentences. One observation per bullet.
- Hedge to the image: "about #9", "consistent with", "suggests", "cannot be excluded at this resolution", "confirm with periapical radiographs".
- Use "about #N" whenever the chart's numbering confidence is low, teeth are isolated beside edentulous spans, or the film is a panoramic with distortion.
- Name the technique error and its effect together (e.g. "The tongue was not placed against the palate, so the maxillary root apices are burned out.").
- No patient identifiers. Patient and date of exposure: "Not provided" unless given.

SECTIONS:
- summary: 1–2 sentences describing the case at a glance (dentition status, key prosthetic/implant features, whether the image is diagnostic).
- study_details: modality (e.g. "Digital panoramic radiograph (OPG)", "Periapical series (n films)"), image files, clinical indication ("Not provided (presumed …)" if not given), diagnostic quality.
- technique_notes: positioning errors, artifacts, ghost images, burnout, cone cuts, focal-trough problems — each with its consequence for interpretation. Empty list if none.
- findings: bullets per region — maxilla, mandible, implants (empty if none), other_structures (condyles, sinuses, nasal cavity, canal, incidental radiopacities/radiolucencies, and a statement on expansile/destructive lesions when the field allows).
- tooth_chart: rows in tooth order #1→#32. Group consecutive teeth into one row (e.g. "#1–#5") only when status, finding and prognosis are identical. Teeth not imaged go in one row with status "Not imaged". Give a provisional prognosis per row from the radiographic evidence (bone support, crown-root ratio, caries extent, endodontic status, remnants = hopeless); missing teeth get "not_applicable".
- impression: numbered conclusions, most important first. Each has a short bold-able title and one or two sentences. Use standard classifications where they apply (e.g. Kennedy class for partially edentulous arches).
- recommendations: numbered, actionable: additional imaging (periapical series, bitewings, paralleling PAs of implants, CBCT with what it should assess), clinical exams (periodontal charting, vertical dimension), treatment-planning options to consider, and retakes with the corrected positioning.
- limitations: one paragraph: what this study can and cannot show, that numbering is approximate when it is, and that the report supports and does not replace the treating clinician's examination and a radiologist's formal read.`;

const REPORT_TOOL = {
  name: 'record_report',
  description: 'Record the structured radiology report.',
  input_schema: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'e.g. "Panoramic radiograph report", "Periapical series report", "Bitewing radiograph report"' },
      summary: { type: 'string' },
      study_details: {
        type: 'object',
        properties: {
          modality: { type: 'string' },
          image_files: { type: 'string' },
          patient_and_date: { type: 'string' },
          clinical_indication: { type: 'string' },
          diagnostic_quality: { type: 'string', enum: ['Diagnostic', 'Acceptable, with limitations', 'Limited', 'Non-diagnostic'] }
        },
        required: ['modality', 'image_files', 'patient_and_date', 'clinical_indication', 'diagnostic_quality']
      },
      technique_notes: { type: 'array', items: { type: 'string' } },
      findings: {
        type: 'object',
        properties: {
          maxilla: { type: 'array', items: { type: 'string' } },
          mandible: { type: 'array', items: { type: 'string' } },
          implants: { type: 'array', items: { type: 'string' } },
          other_structures: { type: 'array', items: { type: 'string' } }
        },
        required: ['maxilla', 'mandible', 'implants', 'other_structures']
      },
      tooth_chart: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            teeth: { type: 'string', description: 'e.g. "#7", "#1–#5", "#14 (area)"' },
            status: { type: 'string' },
            finding: { type: 'string' },
            prognosis: { type: 'string', enum: PROGNOSIS }
          },
          required: ['teeth', 'status', 'finding', 'prognosis']
        }
      },
      impression: {
        type: 'array',
        items: { type: 'object', properties: { title: { type: 'string' }, detail: { type: 'string' } }, required: ['title', 'detail'] }
      },
      recommendations: {
        type: 'array',
        items: { type: 'object', properties: { title: { type: 'string' }, detail: { type: 'string' } }, required: ['title', 'detail'] }
      },
      limitations: { type: 'string' }
    },
    required: ['title', 'summary', 'study_details', 'technique_notes', 'findings', 'tooth_chart', 'impression', 'recommendations', 'limitations']
  }
};

export {
  TOOTH_STATUS, SURFACES, LUCENCY_CATEGORIES, PHASES, PROGNOSIS,
  INVENTORY_SYSTEM, INVENTORY_TOOL,
  RADIOLUCENCY_SYSTEM, RADIOLUCENCY_TOOL,
  REPORT_SYSTEM, REPORT_TOOL,
  PLAN_SYSTEM, PLAN_TOOL
};
