/**
 * Module 2 Forensic Vocabulary (3-Layer, 30 Canonical Concepts CON_001–CON_030),
 * Pure-TypeScript COCO LEB128 RLE & Polygon Mask Decoder, and
 * Deterministic 8-Step SAM 3 Post-Processing Pipeline.
 *
 * Ported faithfully from docs/SAM3_MODULE_HANDOVER.md (Stages V3–V4 & Step R1/R2).
 */

export type ConceptLayer = "default" | "contextual" | "custom";
export type ConceptPriority = "P0" | "P1" | "P2" | "P3";

export interface ConceptSpec {
  concept_id: string;
  canonical_label: string;
  display_label: string;
  category: string;
  layer: ConceptLayer;
  priority: ConceptPriority;
  prompts: string[];
  synonyms: string[];
  confidence_threshold: number;
}

const FORBIDDEN_DISPLAY_PATTERNS = [
  /\bconfirmed\s+blood\b/i,
  /\bhuman\s+blood\b/i,
  /\bdna\s+confirmed\b/i,
  /\bchemical(?:ly)?\s+verified\b/i,
  /\bforensically\s+proven\b/i,
];

export function validateConceptDisplayLabel(label: string): string {
  const trimmed = String(label || "").trim();
  if (!trimmed) throw new Error("Concept display_label must be non-empty.");
  for (const pat of FORBIDDEN_DISPLAY_PATTERNS) {
    if (pat.test(trimmed)) {
      throw new Error(
        `Forensic safeguard violation: display label '${trimmed}' cannot claim confirmed chemical or biological origin from visual imagery alone.`
      );
    }
  }
  return trimmed;
}

export const FORENSIC_VOCAB_VERSION = "1.0.0";

export const BASE_FORENSIC_CONCEPTS: ConceptSpec[] = [
  // Layer 1: Default (18 concepts — primary physical evidence, trace, forensic equipment, personal belongings)
  {
    concept_id: "CON_001",
    canonical_label: "bloodstain",
    display_label: "Suspected bloodstain",
    category: "trace_evidence_candidates",
    layer: "default",
    priority: "P0",
    prompts: ["red stain", "dark red stain on floor"],
    synonyms: ["blood", "bloodstain", "blood stain", "red stain", "suspected bloodstain"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_002",
    canonical_label: "numbered_evidence_marker",
    display_label: "Numbered evidence marker",
    category: "forensic_equipment",
    layer: "default",
    priority: "P0",
    prompts: ["yellow numbered evidence marker"],
    synonyms: ["evidence marker", "yellow tent marker", "numbered marker", "placard"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_003",
    canonical_label: "disposable_glove",
    display_label: "Disposable glove",
    category: "forensic_equipment",
    layer: "default",
    priority: "P1",
    prompts: ["disposable glove"],
    synonyms: ["latex glove", "nitrile glove", "glove"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_004",
    canonical_label: "knife",
    display_label: "Knife",
    category: "physical_evidence",
    layer: "default",
    priority: "P1",
    prompts: ["knife"],
    synonyms: ["folding knife", "kitchen knife", "blade", "pocket knife"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_005",
    canonical_label: "handgun",
    display_label: "Handgun",
    category: "physical_evidence",
    layer: "default",
    priority: "P1",
    prompts: ["handgun"],
    synonyms: ["pistol", "revolver", "firearm", "gun"],
    confidence_threshold: 0.28,
  },
  {
    concept_id: "CON_006",
    canonical_label: "shoe_print",
    display_label: "Shoe print",
    category: "trace_evidence_candidates",
    layer: "default",
    priority: "P2",
    prompts: ["shoe print"],
    synonyms: ["footprint", "footwear impression", "boot print"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_007",
    canonical_label: "bullet_casing",
    display_label: "Bullet casing",
    category: "physical_evidence",
    layer: "default",
    priority: "P2",
    prompts: ["bullet casing"],
    synonyms: ["shell casing", "spent casing", "cartridge case"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_008",
    canonical_label: "broken_glass",
    display_label: "Broken glass",
    category: "trace_evidence_candidates",
    layer: "default",
    priority: "P3",
    prompts: ["broken glass"],
    synonyms: ["glass shards", "shattered glass"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_009",
    canonical_label: "mobile_phone",
    display_label: "Mobile phone",
    category: "personal_belongings",
    layer: "default",
    priority: "P3",
    prompts: ["smartphone"],
    synonyms: ["cell phone", "mobile phone", "phone"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_010",
    canonical_label: "wallet",
    display_label: "Wallet",
    category: "personal_belongings",
    layer: "default",
    priority: "P3",
    prompts: ["wallet"],
    synonyms: ["leather wallet", "bifold wallet", "purse"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_011",
    canonical_label: "keys",
    display_label: "Keys",
    category: "personal_belongings",
    layer: "default",
    priority: "P3",
    prompts: ["keys"],
    synonyms: ["keychain", "house key", "key ring"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_012",
    canonical_label: "pry_tool",
    display_label: "Pry tool / crowbar",
    category: "physical_evidence",
    layer: "default",
    priority: "P3",
    prompts: ["crowbar"],
    synonyms: ["pry bar", "screwdriver", "hammer", "tool"],
    confidence_threshold: 0.28,
  },
  {
    concept_id: "CON_013",
    canonical_label: "bottle",
    display_label: "Bottle",
    category: "containers",
    layer: "default",
    priority: "P3",
    prompts: ["bottle"],
    synonyms: ["glass bottle", "plastic bottle", "water bottle"],
    confidence_threshold: 0.28,
  },
  {
    concept_id: "CON_014",
    canonical_label: "evidence_bag",
    display_label: "Evidence bag",
    category: "forensic_equipment",
    layer: "default",
    priority: "P3",
    prompts: ["evidence bag"],
    synonyms: ["plastic bag", "paper evidence bag"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_015",
    canonical_label: "forensic_scale",
    display_label: "Forensic ruler / scale",
    category: "forensic_equipment",
    layer: "default",
    priority: "P3",
    prompts: ["forensic scale ruler"],
    synonyms: ["ruler", "abfo scale", "measuring tape"],
    confidence_threshold: 0.25,
  },
  {
    concept_id: "CON_016",
    canonical_label: "eyeglasses",
    display_label: "Eyeglasses",
    category: "personal_belongings",
    layer: "default",
    priority: "P3",
    prompts: ["eyeglasses"],
    synonyms: ["glasses", "spectacles", "sunglasses"],
    confidence_threshold: 0.28,
  },
  {
    concept_id: "CON_017",
    canonical_label: "watch",
    display_label: "Wristwatch",
    category: "personal_belongings",
    layer: "default",
    priority: "P3",
    prompts: ["wristwatch"],
    synonyms: ["watch", "smartwatch"],
    confidence_threshold: 0.28,
  },
  {
    concept_id: "CON_018",
    canonical_label: "syringe",
    display_label: "Syringe",
    category: "physical_evidence",
    layer: "default",
    priority: "P3",
    prompts: ["syringe"],
    synonyms: ["needle", "hypodermic syringe"],
    confidence_threshold: 0.28,
  },

  // Layer 2: Contextual (12 concepts — opt-in via includeContextual = true)
  {
    concept_id: "CON_019",
    canonical_label: "document",
    display_label: "Paper document",
    category: "documents_and_accessories",
    layer: "contextual",
    priority: "P3",
    prompts: ["paper document"],
    synonyms: ["letter", "receipt", "notebook", "note"],
    confidence_threshold: 0.3,
  },
  {
    concept_id: "CON_020",
    canonical_label: "id_card",
    display_label: "ID card / badge",
    category: "documents_and_accessories",
    layer: "contextual",
    priority: "P3",
    prompts: ["identification card"],
    synonyms: ["credit card", "card", "passport"],
    confidence_threshold: 0.3,
  },
  {
    concept_id: "CON_021",
    canonical_label: "backpack",
    display_label: "Backpack / bag",
    category: "containers",
    layer: "contextual",
    priority: "P3",
    prompts: ["backpack"],
    synonyms: ["duffel bag", "handbag", "briefcase"],
    confidence_threshold: 0.3,
  },
  {
    concept_id: "CON_022",
    canonical_label: "pill_bottle",
    display_label: "Medication container",
    category: "containers",
    layer: "contextual",
    priority: "P3",
    prompts: ["pill bottle"],
    synonyms: ["medicine bottle", "vial"],
    confidence_threshold: 0.3,
  },
  {
    concept_id: "CON_023",
    canonical_label: "drinking_glass",
    display_label: "Drinking glass / cup",
    category: "containers",
    layer: "contextual",
    priority: "P3",
    prompts: ["drinking glass"],
    synonyms: ["cup", "mug", "wine glass"],
    confidence_threshold: 0.3,
  },
  {
    concept_id: "CON_024",
    canonical_label: "clothing_item",
    display_label: "Clothing / garment",
    category: "personal_belongings",
    layer: "contextual",
    priority: "P3",
    prompts: ["discarded clothing"],
    synonyms: ["jacket", "shirt", "hat", "cap", "scarf"],
    confidence_threshold: 0.3,
  },
  {
    concept_id: "CON_025",
    canonical_label: "footwear",
    display_label: "Shoe / footwear",
    category: "personal_belongings",
    layer: "contextual",
    priority: "P3",
    prompts: ["shoe"],
    synonyms: ["sneaker", "boot", "sandal"],
    confidence_threshold: 0.3,
  },
  {
    concept_id: "CON_026",
    canonical_label: "door_lock",
    display_label: "Door lock / latch",
    category: "scene_context",
    layer: "contextual",
    priority: "P3",
    prompts: ["door lock"],
    synonyms: ["deadbolt", "latch", "padlock", "handle"],
    confidence_threshold: 0.3,
  },
  {
    concept_id: "CON_027",
    canonical_label: "laptop",
    display_label: "Laptop computer",
    category: "documents_and_accessories",
    layer: "contextual",
    priority: "P3",
    prompts: ["laptop"],
    synonyms: ["tablet", "computer"],
    confidence_threshold: 0.3,
  },
  {
    concept_id: "CON_028",
    canonical_label: "rope_tape",
    display_label: "Rope / adhesive tape",
    category: "miscellaneous",
    layer: "contextual",
    priority: "P3",
    prompts: ["duct tape or rope"],
    synonyms: ["rope", "cord", "duct tape", "zip tie"],
    confidence_threshold: 0.28,
  },
  {
    concept_id: "CON_029",
    canonical_label: "cigarette_butt",
    display_label: "Cigarette butt",
    category: "trace_evidence_candidates",
    layer: "contextual",
    priority: "P3",
    prompts: ["cigarette butt"],
    synonyms: ["cigarette", "ash"],
    confidence_threshold: 0.28,
  },
  {
    concept_id: "CON_030",
    canonical_label: "crime_scene_tape",
    display_label: "Barrier / scene tape",
    category: "scene_context",
    layer: "contextual",
    priority: "P3",
    prompts: ["yellow crime scene tape"],
    synonyms: ["police tape", "caution tape"],
    confidence_threshold: 0.3,
  },
];

export function buildActiveVocabulary(opts: {
  includeContextual?: boolean;
  customPrompts?: string[];
}): ConceptSpec[] {
  const active = BASE_FORENSIC_CONCEPTS.filter(
    (c) => c.layer === "default" || (opts.includeContextual && c.layer === "contextual")
  );
  const custom = (opts.customPrompts ?? [])
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p.length <= 64);

  let idx = 1;
  for (const prompt of custom) {
    const safeDisplay = validateConceptDisplayLabel(prompt);
    const canonical = prompt
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || `custom_${idx}`;
    if (active.some((c) => c.canonical_label === canonical)) continue;
    active.push({
      concept_id: `CUST_${String(idx++).padStart(3, "0")}`,
      canonical_label: canonical,
      display_label: safeDisplay,
      category: "custom_investigator_prompt",
      layer: "custom",
      priority: "P1",
      prompts: [prompt],
      synonyms: [prompt.toLowerCase()],
      confidence_threshold: 0.25,
    });
  }
  return active;
}

export function resolveConceptSpec(
  rawPromptOrLabel: string,
  vocab: ConceptSpec[]
): ConceptSpec | null {
  const norm = rawPromptOrLabel.trim().toLowerCase();
  for (const spec of vocab) {
    if (spec.canonical_label.toLowerCase() === norm) return spec;
    if (spec.display_label.toLowerCase() === norm) return spec;
    if (spec.prompts.some((p) => p.toLowerCase() === norm)) return spec;
    if (spec.synonyms.some((s) => s.toLowerCase() === norm)) return spec;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Pure-TypeScript COCO LEB128 RLE Decoder (verified bit-exact m > 2 delta rule)
// ---------------------------------------------------------------------------

/**
 * Decodes COCO compressed RLE string (`counts` as ASCII LEB128 string or integer run-length array)
 * into row-major Uint8Array binary mask of length width * height (values 0 or 1).
 * Note: COCO RLE is column-major (Fortran order: height first, then width).
 */
export function decodeCocoRle(
  counts: string | number[],
  height: number,
  width: number
): Uint8Array {
  if (height <= 0 || width <= 0) {
    throw new Error(`Invalid mask dimensions: ${width}x${height}`);
  }
  const runs: number[] = [];
  if (Array.isArray(counts)) {
    for (const v of counts) runs.push(Number(v));
  } else {
    const str = String(counts);
    let p = 0;
    while (p < str.length) {
      let x = 0;
      let k = 0;
      let more = true;
      while (more && p < str.length) {
        const c = str.charCodeAt(p) - 48;
        x |= (c & 0x1f) << (5 * k);
        more = (c & 0x20) !== 0;
        p += 1;
        k += 1;
        if (!more && (c & 0x10) !== 0) {
          x |= -1 << (5 * k);
        }
      }
      if (runs.length > 2) {
        x += runs[runs.length - 2];
      }
      runs.push(x);
    }
  }

  const mask = new Uint8Array(width * height);
  let colMajorIdx = 0;
  let val = 0;
  const total = width * height;
  for (const runLen of runs) {
    const end = Math.min(total, colMajorIdx + Math.max(0, runLen));
    if (val === 1) {
      for (let i = colMajorIdx; i < end; i++) {
        const col = Math.floor(i / height);
        const row = i % height;
        mask[row * width + col] = 1;
      }
    }
    colMajorIdx = end;
    val = 1 - val;
  }
  return mask;
}

/**
 * Rasterizes polygon ring(s) `[[x, y], ...]` into row-major Uint8Array binary mask (0/1).
 */
export function rasterizePolygonMask(
  polygons: Array<Array<[number, number]>>,
  width: number,
  height: number
): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (const poly of polygons) {
    if (poly.length < 3) continue;
    let minY = height;
    let maxY = 0;
    for (const [, y] of poly) {
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(height - 1, Math.ceil(maxY));
    for (let y = y0; y <= y1; y++) {
      const scanY = y + 0.5;
      const xs: number[] = [];
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i];
        const [xj, yj] = poly[j];
        if ((yi > scanY) !== (yj > scanY)) {
          const x = xi + ((scanY - yi) * (xj - xi)) / (yj - yi);
          xs.push(x);
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xStart = Math.max(0, Math.floor(xs[k]));
        const xEnd = Math.min(width - 1, Math.ceil(xs[k + 1]));
        for (let x = xStart; x <= xEnd; x++) {
          mask[y * width + x] = 1;
        }
      }
    }
  }
  return mask;
}

// ---------------------------------------------------------------------------
// Deterministic 8-Step SAM 3 Post-Processing Pipeline (Stage V4)
// ---------------------------------------------------------------------------

export interface RawSam3Prediction {
  raw_id: string;
  source_prompt: string;
  confidence: number;
  bbox_xyxy: [number, number, number, number];
  mask?: Uint8Array | null;
}

export interface ProcessedSam3Candidate {
  raw_id: string;
  source_prompt: string;
  canonical_label: string;
  display_label: string;
  priority: ConceptPriority;
  confidence: number;
  bbox_xyxy: [number, number, number, number];
  anchor_uv: [number, number];
  mask: Uint8Array | null;
  mask_area_pixels: number | null;
  mask_area_ratio: number | null;
  connected_components: number | null;
  processing_status: "retained" | "suppressed";
  suppression_reason: string | null;
  suppressed_by_raw_id: string | null;
}

export interface PostprocessConfig {
  defaultConfidenceThreshold?: number;
  minMaskAreaPixels?: number;
  maxMaskAreaRatio?: number;
  minMaskBboxOverlap?: number;
  sameClassIouThreshold?: number;
}

const PRIORITY_RANK: Record<ConceptPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

function boxArea(b: [number, number, number, number]): number {
  return Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
}

function boxIoU(a: [number, number, number, number], b: [number, number, number, number]): number {
  const x1 = Math.max(a[0], b[0]);
  const y1 = Math.max(a[1], b[1]);
  const x2 = Math.min(a[2], b[2]);
  const y2 = Math.min(a[3], b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = boxArea(a) + boxArea(b) - inter;
  return union > 0 ? inter / union : 0;
}

function maskIoU(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) return 0;
  let inter = 0;
  let union = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i] > 0;
    const vb = b[i] > 0;
    if (va && vb) inter += 1;
    if (va || vb) union += 1;
  }
  return union > 0 ? inter / union : 0;
}

function countConnectedComponents4(mask: Uint8Array, width: number, height: number): number {
  const visited = new Uint8Array(width * height);
  let count = 0;
  const stack: number[] = [];
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0 || visited[i]) continue;
    count += 1;
    visited[i] = 1;
    stack.push(i);
    while (stack.length > 0) {
      const idx = stack.pop()!;
      const x = idx % width;
      const y = (idx - x) / width;
      if (x > 0 && mask[idx - 1] && !visited[idx - 1]) {
        visited[idx - 1] = 1;
        stack.push(idx - 1);
      }
      if (x + 1 < width && mask[idx + 1] && !visited[idx + 1]) {
        visited[idx + 1] = 1;
        stack.push(idx + 1);
      }
      if (y > 0 && mask[idx - width] && !visited[idx - width]) {
        visited[idx - width] = 1;
        stack.push(idx - width);
      }
      if (y + 1 < height && mask[idx + width] && !visited[idx + width]) {
        visited[idx + width] = 1;
        stack.push(idx + width);
      }
    }
  }
  return count;
}

export function postprocessSam3Predictions(
  rawPredictions: RawSam3Prediction[],
  imageWidth: number,
  imageHeight: number,
  vocab: ConceptSpec[],
  config?: PostprocessConfig
): { retained: ProcessedSam3Candidate[]; suppressed: ProcessedSam3Candidate[] } {
  const defaultThresh = config?.defaultConfidenceThreshold ?? 0.25;
  const minMaskArea = config?.minMaskAreaPixels ?? 4;
  const maxMaskRatio = config?.maxMaskAreaRatio ?? 0.95;
  const minOverlap = config?.minMaskBboxOverlap ?? 0.05;
  const dupIou = config?.sameClassIouThreshold ?? 0.5;
  const frameArea = Math.max(1, imageWidth * imageHeight);

  const validCandidates: ProcessedSam3Candidate[] = [];
  const suppressed: ProcessedSam3Candidate[] = [];

  for (const raw of rawPredictions) {
    // Step 1: Structural & numerical validation
    if (!Number.isFinite(raw.confidence) || raw.confidence < 0 || raw.confidence > 1) continue;
    let [x1, y1, x2, y2] = raw.bbox_xyxy.map(Number) as [number, number, number, number];
    if (![x1, y1, x2, y2].every(Number.isFinite)) continue;
    x1 = Math.max(0, Math.min(imageWidth, x1));
    y1 = Math.max(0, Math.min(imageHeight, y1));
    x2 = Math.max(0, Math.min(imageWidth, x2));
    y2 = Math.max(0, Math.min(imageHeight, y2));
    if (x2 <= x1 || y2 <= y1) continue;
    const clippedBox: [number, number, number, number] = [
      Math.round(x1),
      Math.round(y1),
      Math.round(x2),
      Math.round(y2),
    ];

    // Step 2: Canonical label normalization + priority
    const spec = resolveConceptSpec(raw.source_prompt, vocab);
    const canonical =
      spec?.canonical_label ??
      raw.source_prompt
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    const display = validateConceptDisplayLabel(spec?.display_label ?? raw.source_prompt);
    const priority: ConceptPriority = spec?.priority ?? "P3";
    const thresh = spec?.confidence_threshold ?? defaultThresh;

    // Step 3: Mask diagnostics & validation (if mask present)
    let maskAreaPx: number | null = null;
    let maskRatio: number | null = null;
    let components: number | null = null;
    let anchor: [number, number] = [Math.round((x1 + x2) / 2), Math.round(y2)];
    let validMask: Uint8Array | null = null;
    let maskRejectReason: string | null = null;

    if (raw.mask && raw.mask.length === imageWidth * imageHeight) {
      let area = 0;
      let overlapPx = 0;
      let bottomY = -1;
      let bottomXSum = 0;
      let bottomXCount = 0;
      for (let y = 0; y < imageHeight; y++) {
        const rowOff = y * imageWidth;
        for (let x = 0; x < imageWidth; x++) {
          if (raw.mask[rowOff + x] > 0) {
            area += 1;
            if (x >= clippedBox[0] && x <= clippedBox[2] && y >= clippedBox[1] && y <= clippedBox[3]) {
              overlapPx += 1;
            }
            if (y > bottomY) {
              bottomY = y;
              bottomXSum = x;
              bottomXCount = 1;
            } else if (y === bottomY) {
              bottomXSum += x;
              bottomXCount += 1;
            }
          }
        }
      }
      maskAreaPx = area;
      maskRatio = area / frameArea;
      const bboxArea = Math.max(1, boxArea(clippedBox));
      const overlapRatio = area > 0 ? overlapPx / Math.min(area, bboxArea) : 0;

      if (area < minMaskArea) {
        maskRejectReason = "empty_mask";
      } else if (maskRatio > maxMaskRatio) {
        maskRejectReason = "full_frame_mask";
      } else if (overlapRatio < minOverlap) {
        maskRejectReason = "detached_mask";
      } else {
        validMask = raw.mask;
        components = countConnectedComponents4(raw.mask, imageWidth, imageHeight);
        if (bottomY >= 0 && bottomXCount > 0) {
          anchor = [Math.round(bottomXSum / bottomXCount), bottomY];
        }
      }
    }

    const baseItem: ProcessedSam3Candidate = {
      raw_id: raw.raw_id,
      source_prompt: raw.source_prompt,
      canonical_label: canonical,
      display_label: display,
      priority,
      confidence: Number(raw.confidence.toFixed(4)),
      bbox_xyxy: clippedBox,
      anchor_uv: anchor,
      mask: validMask,
      mask_area_pixels: maskAreaPx,
      mask_area_ratio: maskRatio !== null ? Number(maskRatio.toFixed(5)) : null,
      connected_components: components,
      processing_status: "retained",
      suppression_reason: null,
      suppressed_by_raw_id: null,
    };

    if (maskRejectReason) {
      suppressed.push({
        ...baseItem,
        processing_status: "suppressed",
        suppression_reason: maskRejectReason,
      });
      continue;
    }

    // Step 4: Class-specific confidence filtering (preserves raw confidence)
    if (raw.confidence < thresh) {
      suppressed.push({
        ...baseItem,
        processing_status: "suppressed",
        suppression_reason: `below_confidence_threshold:${thresh}`,
      });
      continue;
    }

    validCandidates.push(baseItem);
  }

  // Step 5–6: Same-class duplicate suppression (preserves 100% of overlapping distinct classes)
  validCandidates.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    const areaDiff = boxArea(b.bbox_xyxy) - boxArea(a.bbox_xyxy);
    if (areaDiff !== 0) return areaDiff;
    return a.raw_id.localeCompare(b.raw_id);
  });

  const retained: ProcessedSam3Candidate[] = [];
  for (const cand of validCandidates) {
    let dupOf: ProcessedSam3Candidate | null = null;
    for (const kept of retained) {
      if (kept.canonical_label !== cand.canonical_label) continue;
      const bIou = boxIoU(kept.bbox_xyxy, cand.bbox_xyxy);
      const mIou = kept.mask && cand.mask ? maskIoU(kept.mask, cand.mask) : 0;
      if (bIou >= dupIou || mIou >= dupIou) {
        dupOf = kept;
        break;
      }
    }
    if (dupOf) {
      suppressed.push({
        ...cand,
        processing_status: "suppressed",
        suppression_reason: "duplicate_same_class",
        suppressed_by_raw_id: dupOf.raw_id,
      });
    } else {
      retained.push(cand);
    }
  }

  // Step 7: Deterministic priority + confidence sorting
  retained.sort((a, b) => {
    const pr = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (pr !== 0) return pr;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return a.raw_id.localeCompare(b.raw_id);
  });
  suppressed.sort((a, b) => a.raw_id.localeCompare(b.raw_id));

  return { retained, suppressed };
}
