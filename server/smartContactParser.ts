import { generateStructuredJSON } from './aiProvider.ts';
import type { ConsentStatus, ImportPreviewRow, SmartImportMeta } from '../src/types/crm.ts';

export interface SmartExtractedContact {
  full_name: string;
  phone_raw: string;
  email: string;
  company: string;
  category: string;
  consent_status?: ConsentStatus;
  notes: string;
  confidence: number;
  source: 'ai' | 'heuristic' | 'structured';
}

export interface SmartParseOptions {
  defaultCountryCode?: string; // e.g. '92', '971', '1', ''
  defaultCategory?: string;
  useAI?: boolean;
  existingPhones?: Set<string>;
}

export interface SmartParseResult {
  rows: ImportPreviewRow[];
  meta: SmartImportMeta;
}

// ============================================================================
// DIGIT & PHONE NORMALIZATION (Urdu/Arabic digits, Pakistani + International)
// ============================================================================

const ARABIC_URDU_DIGITS: Record<string, string> = {
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
  '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
  '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
};

export function normalizeDigits(input: string): string {
  return String(input || '')
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    .replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_URDU_DIGITS[ch] ?? ch);
}

export function normalizeSmartPhone(
  rawInput: string,
  defaultCountryCode = '92'
): { e164: string; valid: boolean } {
  const cleaned = normalizeDigits(rawInput).trim();
  if (!cleaned) return { e164: '', valid: false };

  const cc = defaultCountryCode.replace(/\D/g, '');
  const hasPlus = cleaned.startsWith('+');
  let digits = cleaned.replace(/\D/g, '');

  if (!digits) return { e164: cleaned, valid: false };

  // Convert leading 00 international prefix (e.g. 00923001234567 -> 923001234567)
  if (!hasPlus && digits.startsWith('00') && digits.length >= 10) {
    digits = digits.slice(2);
    const e164 = `+${digits}`;
    return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
  }

  if (hasPlus) {
    // Handle edge case like +9203001234567 -> +923001234567
    if (cc && digits.startsWith(`${cc}0`) && digits.length >= cc.length + 10) {
      digits = cc + digits.slice(cc.length + 1);
    }
    const e164 = `+${digits}`;
    return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
  }

  // Country-specific smart handling when no '+' is present
  if (cc === '92') {
    // Pakistani mobile: 03001234567 (11 digits) -> +923001234567
    if (/^03\d{9}$/.test(digits)) {
      return { e164: `+92${digits.slice(1)}`, valid: true };
    }
    // Pakistani mobile missing leading 0: 3001234567 (10 digits) -> +923001234567
    if (/^3\d{9}$/.test(digits)) {
      return { e164: `+92${digits}`, valid: true };
    }
    // Pakistani with 9203...: 9203001234567 -> +923001234567
    if (/^9203\d{9}$/.test(digits)) {
      return { e164: `+92${digits.slice(3)}`, valid: true };
    }
    // Pakistani with 923...: 923001234567 -> +923001234567
    if (/^923\d{9}$/.test(digits)) {
      return { e164: `+${digits}`, valid: true };
    }
    // Pakistani landline: 0685871234, 04235712345, 02134567890 (9-11 digits starting with 0)
    if (/^0[2-9]\d{7,9}$/.test(digits)) {
      return { e164: `+92${digits.slice(1)}`, valid: true };
    }
  } else if (cc) {
    // General default country code handling
    if (digits.startsWith('0') && digits.length >= 8 && digits.length <= 11) {
      const e164 = `+${cc}${digits.slice(1)}`;
      return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
    }
    if (!digits.startsWith(cc) && digits.length >= 7 && digits.length <= 10) {
      const e164 = `+${cc}${digits}`;
      return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
    }
  }

  // Fallback: assume digits already include country code
  const e164 = `+${digits}`;
  return { e164, valid: /^\+[1-9]\d{7,14}$/.test(e164) };
}

function normalizeConsentValue(raw?: string): ConsentStatus {
  const val = String(raw || '').trim().toLowerCase();
  if (['opted_out', 'optout', 'opt_out', 'unsubscribe', 'unsubscribed', 'no', 'stop'].includes(val)) {
    return 'opted_out';
  }
  if (['pending', 'unverified', 'unknown'].includes(val)) {
    return 'pending';
  }
  return 'opted_in';
}

// ============================================================================
// SMART CATEGORY / BUSINESS TYPE AUTO-DETECTION
// ============================================================================

const CATEGORY_RULES: Array<{ category: string; pattern: RegExp }> = [
  { category: 'Pharmacy & Medical', pattern: /\b(pharmacy|pharmacies|medical|chemist|medicine|dawakhana|clinic|hospital|doctor|dr\.?|dental|dentist|lab|laboratory|diagnostic|health|healthcare|medicos|surgical|optical|eye care)\b/i },
  { category: 'Restaurant & Food', pattern: /\b(restaurant|restaurants|cafe|coffee|hotel|bakery|bakers|pizza|burger|biryani|fast\s*food|catering|sweets|halwai|dhaba|food|kitchen|grill|bbq|shawarma|ice\s*cream|juice)\b/i },
  { category: 'Real Estate & Property', pattern: /\b(real\s*estate|property|properties|builders|developers|estate|housing|plots|construction|architect|interior|tiles|marble|sanitary|hardware|cement|steel|paint|furnish)\b/i },
  { category: 'E-Commerce & Store', pattern: /\b(e-?commerce|online\s*store|shopify|woocommerce|daraz|amazon|dropship|storefront)\b/i },
  { category: 'Mobile App Development', pattern: /\b(mobile\s*app|android\s*app|ios\s*app|flutter|react\s*native|apk|app\s*dev)\b/i },
  { category: 'Website Development', pattern: /\b(website|web\s*dev|web\s*design|landing\s*page|portfolio|wordpress|domain|web\s*site|web\s*app)\b/i },
  { category: 'Custom Software & CRM', pattern: /\b(software|erp|pos|crm|billing\s*system|management\s*system|saas|inventory\s*system|portal|dashboard)\b/i },
  { category: 'Business Automation & AI', pattern: /\b(automation|whatsapp\s*bot|chatbot|ai\s*agent|n8n|workflow|auto\s*reply)\b/i },
  { category: 'Digital Marketing & Media', pattern: /\b(marketing|seo|social\s*media|smma|facebook\s*ads|meta\s*ads|branding|agency|studio|graphics|video\s*edit|photography|media)\b/i },
  { category: 'Education & Academy', pattern: /\b(school|college|academy|university|institute|tuition|coaching|montessori|campus|education|training)\b/i },
  { category: 'Retail & Fashion', pattern: /\b(garments|boutique|fashion|cloth|clothes|fabric|textile|tailor|shoes|footwear|jewelry|jewellers|cosmetics|mart|superstore|grocery|kiryana|electronics|mobile\s*shop|mobiles|computer|laptop|traders|enterprises|collection)\b/i },
  { category: 'Automotive & Travel', pattern: /\b(motors|car\s*showroom|showroom|auto|autos|garage|workshop|tyres|tires|rent\s*a\s*car|travel|tours|tourism|cargo|logistics|transport|delivery|courier)\b/i },
  { category: 'Salon, Beauty & Fitness', pattern: /\b(salon|saloon|parlour|parlor|spa|beauty|makeup|barber|gym|fitness|crossfit)\b/i },
  { category: 'Guest House & Hospitality', pattern: /\b(guest\s*house|resort|motel|lodge|hostel|inn|marquee|banquet|marriage\s*hall|event\s*hall)\b/i },
  { category: 'Finance & Legal', pattern: /\b(accountant|tax|lawyer|advocate|law\s*firm|consultant|consultancy|insurance|bank|finance|solar|energy)\b/i },
];

export function detectCategoryFromText(text: string, fallback = 'General Lead'): string {
  const s = String(text || '').trim();
  if (!s) return fallback;
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(s)) {
      return rule.category;
    }
  }
  return fallback;
}

// ============================================================================
// LOCAL SMART HEURISTIC PARSER (Handles messy TXT, multi-line, VCF, JSON, KV)
// ============================================================================

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
// Matches international or local phone numbers (Pakistani, US, UK, UAE, etc.)
const PHONE_REGEX =
  /(?:\+|00)?\d[\d\s().-]{6,18}\d/g;

function extractPhoneCandidates(text: string): string[] {
  const normalized = normalizeDigits(text);
  const matches = normalized.match(PHONE_REGEX) || [];
  const results: string[] = [];
  for (const m of matches) {
    const digitsOnly = m.replace(/\D/g, '');
    // Reject dates like 2026-12-22 (8 digits starting with 202x/199x) or tiny numbers
    if (digitsOnly.length < 8 || digitsOnly.length > 15) continue;
    if (/^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/.test(digitsOnly)) continue;
    if (/^\d{4}[-/]\d{2}[-/]\d{2}$/.test(m.trim())) continue;
    if (/^\d{2}[-/]\d{2}[-/]\d{4}$/.test(m.trim())) continue;
    results.push(m.trim());
  }
  return results;
}

function cleanNameCandidate(raw: string): string {
  return raw
    .replace(/^[\d#.)\-\s*•●▪︎–—]+/, '') // leading list numbers like "1.", "2)", "-", "•"
    .replace(/^(?:name|client|customer|contact|owner|person|business|shop|lead)\s*[:=\-]\s*/i, '')
    .replace(/\b(?:phone|ph|mob|mobile|tel|whatsapp|wa|cell|num|number|contact|call)\s*[:=\-]?\s*$/i, '')
    .replace(/[|,:;\-–—]+$/g, '')
    .replace(/^[|,:;\-–—]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function isLikelySectionHeading(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 60) return null;
  if (extractPhoneCandidates(trimmed).length > 0) return null;
  if (EMAIL_REGEX.test(trimmed)) return null;

  // Explicit heading markers: === Category ===, ### Category, [Category], --- Category ---, Category:
  const explicitMatch =
    trimmed.match(/^(?:={2,}|#{1,4}|-{2,}|\*{2,}|\[)\s*([^=\-#*\[\]]{2,45}?)\s*(?:={2,}|-{2,}|\*{2,}|\])?$/) ||
    trimmed.match(/^(?:category|type|industry|niche|service|list)\s*[:=\-]\s*(.{2,45})$/i);
  if (explicitMatch) {
    const label = explicitMatch[1].replace(/[:\-]+$/, '').trim();
    if (label.length >= 2) return label;
  }

  // Short line ending with ':' that matches a known category or looks like a heading
  if (trimmed.endsWith(':') && trimmed.length <= 38 && trimmed.split(/\s+/).length <= 4) {
    const label = trimmed.slice(0, -1).trim();
    if (!/^(name|phone|number|whatsapp|email|company|address|notes|city|contact)$/i.test(label)) {
      return label;
    }
  }

  return null;
}

function parseVCardText(text: string): SmartExtractedContact[] {
  const cards = text.split(/BEGIN:VCARD/i).slice(1);
  const out: SmartExtractedContact[] = [];
  for (const card of cards) {
    const fnMatch = card.match(/^FN(?:;[^:]*)?:(.+)$/im);
    const nMatch = card.match(/^N(?:;[^:]*)?:([^;\r\n]*);([^;\r\n]*)/im);
    const telMatches = Array.from(card.matchAll(/^TEL(?:;[^:]*)?:(.+)$/gim)).map((m) => m[1].trim());
    const emailMatch = card.match(/^EMAIL(?:;[^:]*)?:(.+)$/im);
    const orgMatch = card.match(/^ORG(?:;[^:]*)?:(.+)$/im);
    const noteMatch = card.match(/^NOTE(?:;[^:]*)?:(.+)$/im);
    const catMatch = card.match(/^CATEGORIES(?:;[^:]*)?:(.+)$/im);

    const name = (
      fnMatch?.[1] ||
      (nMatch ? `${nMatch[2]} ${nMatch[1]}`.trim() : '') ||
      orgMatch?.[1] ||
      ''
    ).trim();
    const company = (orgMatch?.[1] || '').replace(/;+$/, '').trim();
    const email = (emailMatch?.[1] || '').trim();
    const notes = (noteMatch?.[1] || '').trim();
    const category =
      catMatch?.[1]?.split(',')[0]?.trim() ||
      detectCategoryFromText(`${name} ${company} ${notes}`, 'General Lead');

    for (const tel of telMatches) {
      if (!tel) continue;
      out.push({
        full_name: name || tel,
        phone_raw: tel,
        email,
        company,
        category,
        notes,
        confidence: 95,
        source: 'structured',
      });
    }
  }
  return out;
}

function parseJsonContacts(text: string): SmartExtractedContact[] | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    const list: Record<string, unknown>[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.contacts)
        ? parsed.contacts
        : Array.isArray(parsed?.rows)
          ? parsed.rows
          : Array.isArray(parsed?.data)
            ? parsed.data
            : [];
    if (list.length === 0) return null;
    return parseTabularRecordsSmart(list);
  } catch {
    return null;
  }
}

export function parseTabularRecordsSmart(
  records: Record<string, unknown>[],
  defaultCategory = 'General Lead'
): SmartExtractedContact[] {
  const out: SmartExtractedContact[] = [];

  for (const row of records) {
    const entries = Object.entries(row).map(([k, v]) => ({
      key: k.trim().toLowerCase().replace(/[^a-z0-9]/g, ''),
      rawKey: k.trim(),
      val: String(v ?? '').trim(),
    }));
    const nonEmpty = entries.filter((e) => e.val.length > 0);
    if (nonEmpty.length === 0) continue;

    const byKey = (keys: string[]) =>
      nonEmpty.find((e) => keys.includes(e.key))?.val || '';

    // 1. Phone: key match first, then value pattern match
    let phoneRaw = byKey([
      'whatsappnumber', 'whatsapp', 'phone', 'phonenumber', 'mobile',
      'mobilenumber', 'number', 'contactnumber', 'tel', 'cell', 'phonee164',
    ]);
    if (!phoneRaw) {
      for (const e of nonEmpty) {
        const candidates = extractPhoneCandidates(e.val);
        if (candidates.length > 0) {
          phoneRaw = candidates[0];
          break;
        }
      }
    }
    if (!phoneRaw) continue;

    // 2. Email
    let email = byKey(['email', 'emailaddress', 'mail']);
    if (!email) {
      for (const e of nonEmpty) {
        const m = e.val.match(EMAIL_REGEX);
        if (m) {
          email = m[0];
          break;
        }
      }
    }

    // 3. Name
    let fullName = byKey([
      'customername', 'fullname', 'name', 'clientname', 'client',
      'contactname', 'contact', 'leadname', 'businessname', 'shopname', 'title',
    ]);

    // 4. Company
    const company = byKey(['company', 'companyname', 'organization', 'business', 'shop', 'brand', 'store']);

    // 5. Category / Service Interest
    let category = byKey([
      'category', 'serviceinterest', 'service', 'interest', 'industry',
      'niche', 'type', 'businesstype', 'segment', 'tag', 'tags',
    ]);

    // 6. Consent
    const consentRaw = byKey(['consentstatus', 'consent', 'optin', 'status']);

    // 7. Notes
    const notesParts: string[] = [];
    const directNotes = byKey(['customnotes', 'notes', 'note', 'remarks', 'comment', 'comments', 'address', 'location', 'city', 'details']);
    if (directNotes) notesParts.push(directNotes);

    // If name is still empty, pick the best text column that isn't phone/email/category/consent
    if (!fullName) {
      const candidate = nonEmpty.find(
        (e) =>
          e.val !== phoneRaw &&
          e.val !== email &&
          e.val !== category &&
          e.val !== consentRaw &&
          extractPhoneCandidates(e.val).length === 0 &&
          !EMAIL_REGEX.test(e.val)
      );
      if (candidate) fullName = cleanNameCandidate(candidate.val);
    }

    if (!category) {
      category = detectCategoryFromText(
        `${fullName} ${company} ${notesParts.join(' ')}`,
        defaultCategory
      );
    }

    out.push({
      full_name: fullName || company || phoneRaw,
      phone_raw: phoneRaw,
      email,
      company: company === fullName ? '' : company,
      category,
      consent_status: normalizeConsentValue(consentRaw),
      notes: notesParts.join(' | ').trim(),
      confidence: 92,
      source: 'structured',
    });
  }

  return out;
}

export function extractContactsHeuristically(
  rawText: string,
  defaultCategory = 'General Lead'
): SmartExtractedContact[] {
  const normalizedText = normalizeDigits(rawText).trim();
  if (!normalizedText) return [];

  // Check vCard
  if (/BEGIN:VCARD/i.test(normalizedText)) {
    const vcards = parseVCardText(normalizedText);
    if (vcards.length > 0) return vcards;
  }

  // Check JSON
  const jsonContacts = parseJsonContacts(normalizedText);
  if (jsonContacts && jsonContacts.length > 0) {
    return jsonContacts;
  }

  const lines = normalizedText.split(/\r?\n/);
  const results: SmartExtractedContact[] = [];

  // Check if text is organized in multi-line key-value / blank-line blocks
  // where phone is on its own line and name is on the previous line
  let activeSectionCategory: string | null = null;
  let pendingNameLine: string | null = null;
  let pendingCompany: string | null = null;
  let pendingEmail: string | null = null;
  let pendingCategory: string | null = null;
  let pendingNotes: string[] = [];

  const flushPendingReset = () => {
    pendingNameLine = null;
    pendingCompany = null;
    pendingEmail = null;
    pendingCategory = null;
    pendingNotes = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();

    if (!rawLine) {
      flushPendingReset();
      continue;
    }

    // Section heading check
    const heading = isLikelySectionHeading(rawLine);
    if (heading) {
      activeSectionCategory = heading;
      flushPendingReset();
      continue;
    }

    // Key-value lines without a phone number (part of a multi-line contact block)
    const phonesInLine = extractPhoneCandidates(rawLine);

    if (phonesInLine.length === 0) {
      const emailMatch = rawLine.match(EMAIL_REGEX);
      if (emailMatch) {
        if (results.length > 0 && i > 0 && lines[i - 1].trim() !== '' && !results[results.length - 1].email) {
          results[results.length - 1].email = emailMatch[0];
        } else {
          pendingEmail = emailMatch[0];
        }
        continue;
      }

      const kvMatch = rawLine.match(/^([a-zA-Z\s]{2,20})\s*[:=\-]\s*(.+)$/);
      if (kvMatch) {
        const key = kvMatch[1].trim().toLowerCase();
        const val = kvMatch[2].trim();
        if (/^(name|client|customer|owner|contact|lead)$/.test(key)) {
          pendingNameLine = cleanNameCandidate(val);
          continue;
        }
        if (/^(company|business|shop|brand|org|organization)$/.test(key)) {
          if (results.length > 0 && i > 0 && lines[i - 1].trim() !== '' && !pendingNameLine && !results[results.length - 1].company) {
            results[results.length - 1].company = val;
          } else {
            pendingCompany = val;
          }
          continue;
        }
        if (/^(category|service|interest|type|niche|industry)$/.test(key)) {
          if (results.length > 0 && i > 0 && lines[i - 1].trim() !== '' && !pendingNameLine) {
            results[results.length - 1].category = val;
          } else {
            pendingCategory = val;
          }
          continue;
        }
        if (/^(address|city|location|notes|note|details|remarks|budget)$/.test(key)) {
          if (results.length > 0 && i > 0 && lines[i - 1].trim() !== '' && !pendingNameLine) {
            results[results.length - 1].notes = [results[results.length - 1].notes, `${kvMatch[1].trim()}: ${val}`]
              .filter(Boolean)
              .join(' | ');
          } else {
            pendingNotes.push(`${kvMatch[1].trim()}: ${val}`);
          }
          continue;
        }
      }

      // Plain text line without phone: likely a name/business line preceding a phone line,
      // OR a trailing note/category for the contact on the immediately preceding line
      const nextLine = (lines[i + 1] || '').trim();
      const nextHasPhone = nextLine ? extractPhoneCandidates(nextLine).length > 0 : false;
      if (nextHasPhone || !pendingNameLine) {
        pendingNameLine = cleanNameCandidate(rawLine);
      } else {
        const inferredCat = detectCategoryFromText(rawLine, '');
        if (inferredCat && !pendingCategory) {
          pendingCategory = inferredCat;
        } else {
          pendingNotes.push(rawLine);
        }
      }
      continue;
    }

    // Line HAS one or more phone numbers!
    const emailMatch = rawLine.match(EMAIL_REGEX);
    const lineEmail = emailMatch ? emailMatch[0] : pendingEmail || '';

    // Check if the line uses clear delimiters (|, tab, comma, semicolon, " - ", " — ")
    const delimiterSplit = rawLine
      .split(/\t|\s*\|\s*|\s*;\s*|\s+[-–—]\s+|,\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

    const primaryPhone = phonesInLine[0];

    let fullName = '';
    let company = pendingCompany || '';
    let category = pendingCategory || '';
    const extraNotes: string[] = [...pendingNotes];

    if (delimiterSplit.length >= 2) {
      // Remove phone and email segments to inspect remaining text tokens
      const textSegments: string[] = [];
      for (const seg of delimiterSplit) {
        if (extractPhoneCandidates(seg).length > 0) {
          // Sometimes a segment has "Name 03001234567" together
          const stripped = cleanNameCandidate(seg.replace(PHONE_REGEX, '').trim());
          if (stripped.length >= 2 && !/^(ph|phone|mob|mobile|tel|wa|whatsapp|cell|num|number)$/i.test(stripped)) {
            textSegments.push(stripped);
          }
          continue;
        }
        if (EMAIL_REGEX.test(seg)) continue;
        const cleaned = cleanNameCandidate(seg);
        if (cleaned) textSegments.push(cleaned);
      }

      if (textSegments.length >= 1) {
        fullName = textSegments[0];
      }
      if (textSegments.length >= 2) {
        // Check if 2nd segment looks like a category, an address/note, or a company
        const second = textSegments[1];
        const catCheck = detectCategoryFromText(second, '');
        const looksLikeAddress =
          /\b(road|rd\.?|street|st\.?|chowk|town|colony|block|phase|sector|bazar|bazaar|market|plaza|near|opp\.?|opposite|ryk|rahim\s*yar\s*khan|lahore|karachi|islamabad|rawalpindi|multan|bahawalpur|sadiqabad|khanpur|faisalabad|peshawar|quetta|dubai|riyadh)\b/i.test(
            second
          );
        if (catCheck) {
          category = category || (second.length <= 32 ? second : catCheck);
        } else if (looksLikeAddress) {
          extraNotes.push(second);
        } else if (textSegments.length === 2 && !activeSectionCategory) {
          category = category || second;
        } else if (textSegments.length === 2 && activeSectionCategory) {
          extraNotes.push(second);
        } else {
          company = company || second;
        }
      }
      if (textSegments.length >= 3) {
        const third = textSegments[2];
        if (!category) {
          category = third;
        } else {
          extraNotes.push(third);
        }
        for (let k = 3; k < textSegments.length; k++) {
          extraNotes.push(textSegments[k]);
        }
      }
    } else {
      // Free-form line: strip phone & email to get remaining text
      let remainder = rawLine.replace(PHONE_REGEX, ' ');
      if (lineEmail) remainder = remainder.replace(lineEmail, ' ');
      const cleanedRemainder = cleanNameCandidate(remainder);

      if (cleanedRemainder.length >= 2) {
        // Check for parenthetical category/note like "Ali Khan (Real Estate)"
        const parenMatch = cleanedRemainder.match(/^(.+?)\s*\(([^)]+)\)\s*$/);
        if (parenMatch) {
          fullName = cleanNameCandidate(parenMatch[1]);
          const inner = parenMatch[2].trim();
          const catCheck = detectCategoryFromText(inner, '');
          if (catCheck) {
            category = category || inner;
          } else {
            extraNotes.push(inner);
          }
        } else {
          fullName = cleanedRemainder;
        }
      }
    }

    // Use pendingNameLine from previous line if current line had only a phone (or label like "Phone: 0300...")
    if ((!fullName || fullName.length < 2) && pendingNameLine) {
      fullName = pendingNameLine;
    }

    // Determine category
    const combinedContext = `${fullName} ${company} ${extraNotes.join(' ')}`;
    const finalCategory =
      category ||
      activeSectionCategory ||
      detectCategoryFromText(combinedContext, defaultCategory);

    // If a line contains multiple phone numbers, attach primary to contact and keep extras in notes (or separate if distinct)
    if (phonesInLine.length > 1) {
      extraNotes.push(`Alt phone: ${phonesInLine.slice(1).join(', ')}`);
    }

    results.push({
      full_name: fullName || company || primaryPhone,
      phone_raw: primaryPhone,
      email: lineEmail,
      company: company === fullName ? '' : company,
      category: finalCategory,
      consent_status: 'opted_in',
      notes: extraNotes.filter(Boolean).join(' | ').trim(),
      confidence: fullName && fullName !== primaryPhone ? 84 : 68,
      source: 'heuristic',
    });

    flushPendingReset();
  }

  return results;
}

// ============================================================================
// AI-POWERED DEEP CONTACT EXTRACTION (Uses Multi-Provider Failover Pool)
// ============================================================================

interface AIContactExtractionResponse {
  contacts: Array<{
    full_name?: string;
    phone?: string;
    category?: string;
    company?: string;
    email?: string;
    notes?: string;
    confidence?: number;
  }>;
}

function splitTextIntoChunks(rawText: string, maxChars = 4200): string[] {
  if (rawText.length <= maxChars) return [rawText];

  const lines = rawText.split(/\r?\n/);
  const chunks: string[] = [];
  let current: string[] = [];
  let currentLen = 0;

  for (const line of lines) {
    if (currentLen + line.length + 1 > maxChars && current.length > 0) {
      chunks.push(current.join('\n'));
      current = [];
      currentLen = 0;
    }
    current.push(line);
    currentLen += line.length + 1;
  }
  if (current.length > 0) {
    chunks.push(current.join('\n'));
  }
  return chunks.slice(0, 8); // Safety cap: up to ~33KB per AI parse request
}

const AI_CONTACT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    contacts: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          full_name: { type: 'string' },
          phone: { type: 'string' },
          category: { type: 'string' },
          company: { type: 'string' },
          email: { type: 'string' },
          notes: { type: 'string' },
          confidence: { type: 'number' },
        },
        required: ['full_name', 'phone', 'category'],
      },
    },
  },
  required: ['contacts'],
};

async function runAIExtractionOnText(
  rawText: string,
  defaultCountryCode: string,
  defaultCategory: string
): Promise<{
  contacts: SmartExtractedContact[];
  provider: string;
  model: string;
  chunksProcessed: number;
}> {
  const chunks = splitTextIntoChunks(rawText, 4200);
  const allContacts: SmartExtractedContact[] = [];
  let providerUsed = '';
  let modelUsed = '';

  const systemInstruction = `You are an elite CRM Contact & Lead Extraction Engine for HAXEN CRM.
Your job is to parse ANY raw, messy, unstructured, or structured text (WhatsApp lists, lead dumps, notes, paragraphs, multi-line blocks, tables, mixed English/Urdu/Roman Urdu) and accurately extract EVERY contact/lead.

STRICT RULES:
1. ACCURATE PAIRING: Carefully match each phone number to its exact client/person/business name. Never mix up a name from one entry with a phone number from another entry.
2. PHONE: Extract the exact phone number string into "phone" (e.g. "0300-1234567", "+923211234567", "+14155550191"). Default country code if missing is +${defaultCountryCode || '92'}.
3. FULL NAME: Put the clean person name or primary business/client name in "full_name" (strip numbering like "1.", labels like "Name:", emojis, or trailing punctuation).
4. CATEGORY: Automatically detect and assign a clean, consistent "category" for every contact (e.g. "Pharmacy & Medical", "Restaurant & Food", "Real Estate & Property", "Website Development", "Mobile App Development", "E-Commerce & Store", "Custom Software & CRM", "Retail & Fashion", "Education & Academy", "Automotive & Travel", "Salon, Beauty & Fitness", "Digital Marketing & Media", or the exact section/category heading present in the text). If none is obvious, use "${defaultCategory}".
5. COMPANY: If both a person name and a business/shop name exist, put person in "full_name" and business in "company". If only a business name exists, put it in "full_name" and leave "company" empty.
6. EMAIL & NOTES: Put any email in "email". Put city, address, requirements, budget, alternate phone, or extra context in "notes".
7. CONFIDENCE: Integer 50-100 representing extraction certainty.
8. Extract ALL contacts in the text without skipping any. Return ONLY valid JSON: { "contacts": [ ... ] }.`;

  // Process chunks with concurrency of 2 for speed + reliability
  for (let i = 0; i < chunks.length; i += 2) {
    const batch = chunks.slice(i, i + 2);
    const settled = await Promise.all(
      batch.map((chunk, idx) =>
        generateStructuredJSON<AIContactExtractionResponse>({
          systemInstruction,
          prompt: `Extract all contacts from this text (part ${i + idx + 1}/${chunks.length}):\n\n"""\n${chunk}\n"""`,
          geminiSchema: AI_CONTACT_SCHEMA,
        })
      )
    );

    for (const res of settled) {
      if (!providerUsed) {
        providerUsed = res.provider;
        modelUsed = res.model;
      }
      const list = Array.isArray(res.data?.contacts) ? res.data.contacts : [];
      for (const item of list) {
        const phoneRaw = String(item.phone || '').trim();
        if (!phoneRaw) continue;
        const fullName = cleanNameCandidate(String(item.full_name || '').trim());
        const company = String(item.company || '').trim();
        const email = String(item.email || '').trim();
        const notes = String(item.notes || '').trim();
        const category =
          String(item.category || '').trim() ||
          detectCategoryFromText(`${fullName} ${company} ${notes}`, defaultCategory);
        const confidence =
          typeof item.confidence === 'number' && Number.isFinite(item.confidence)
            ? Math.min(100, Math.max(40, Math.round(item.confidence)))
            : 94;

        allContacts.push({
          full_name: fullName || company || phoneRaw,
          phone_raw: phoneRaw,
          email,
          company: company === fullName ? '' : company,
          category,
          consent_status: 'opted_in',
          notes,
          confidence,
          source: 'ai',
        });
      }
    }
  }

  return {
    contacts: allContacts,
    provider: providerUsed,
    model: modelUsed,
    chunksProcessed: chunks.length,
  };
}

// ============================================================================
// MAIN ORCHESTRATOR: HYBRID AI + HEURISTIC + DEDUP + VALIDATION
// ============================================================================

function finalizePreviewRows(
  extracted: SmartExtractedContact[],
  defaultCountryCode: string,
  defaultCategory: string,
  existingPhones: Set<string>
): ImportPreviewRow[] {
  const seenInBatch = new Set<string>();
  const rows: ImportPreviewRow[] = [];

  extracted.forEach((item, idx) => {
    const { e164, valid } = normalizeSmartPhone(item.phone_raw, defaultCountryCode);
    const inCrm = valid && existingPhones.has(e164);
    const inFile = valid && !inCrm && seenInBatch.has(e164);
    const isDup = inCrm || inFile;
    if (valid) seenInBatch.add(e164);

    const category =
      item.category?.trim() ||
      detectCategoryFromText(`${item.full_name} ${item.company} ${item.notes}`, defaultCategory);

    rows.push({
      row_index: idx + 1,
      full_name: item.full_name?.trim() || e164 || item.phone_raw,
      phone_raw: item.phone_raw,
      phone_e164: e164,
      email: item.email?.trim() || '',
      company: item.company?.trim() || '',
      service_interest: category,
      consent_status: item.consent_status || 'opted_in',
      notes: item.notes?.trim() || '',
      is_valid_e164: valid,
      is_duplicate: isDup,
      duplicate_source: inCrm ? 'existing_crm' : inFile ? 'in_file' : null,
      approved: valid && !isDup,
      error: !valid
        ? 'Invalid phone number (edit inline to fix)'
        : inCrm
          ? 'Already in CRM (check to update)'
          : inFile
            ? 'Duplicate in file'
            : null,
      confidence: item.confidence,
      extraction_source: item.source,
    });
  });

  return rows;
}

export async function smartParseRawText(
  rawText: string,
  options: SmartParseOptions = {}
): Promise<SmartParseResult> {
  const defaultCountryCode = options.defaultCountryCode ?? '92';
  const defaultCategory = options.defaultCategory?.trim() || 'General Lead';
  const useAI = options.useAI !== false;
  const existingPhones = options.existingPhones ?? new Set<string>();

  // Always run fast local heuristic parser as instant baseline & safety net
  const heuristicContacts = extractContactsHeuristically(rawText, defaultCategory);

  let finalExtracted: SmartExtractedContact[] = heuristicContacts;
  let engine: SmartImportMeta['engine'] = 'heuristic';
  let providerUsed: string | null = null;
  let modelUsed: string | null = null;
  let aiFallbackReason: string | null = null;
  let chunksProcessed = 1;

  // Skip AI for pure structured vCard/JSON where fields are already explicit
  const isAlreadyStructured =
    heuristicContacts.length > 0 && heuristicContacts.every((c) => c.source === 'structured');

  if (isAlreadyStructured) {
    engine = 'structured';
  } else if (useAI && rawText.trim().length > 0) {
    try {
      const aiRes = await runAIExtractionOnText(rawText, defaultCountryCode, defaultCategory);
      providerUsed = aiRes.provider;
      modelUsed = aiRes.model;
      chunksProcessed = aiRes.chunksProcessed;

      if (aiRes.contacts.length > 0) {
        // Hybrid merge: keep all AI contacts + recover any valid phone number AI might have missed
        const aiPhones = new Set(
          aiRes.contacts.map((c) => normalizeSmartPhone(c.phone_raw, defaultCountryCode).e164)
        );
        const recovered = heuristicContacts.filter((hc) => {
          const norm = normalizeSmartPhone(hc.phone_raw, defaultCountryCode);
          return norm.valid && !aiPhones.has(norm.e164);
        });

        finalExtracted = [...aiRes.contacts, ...recovered];
        engine = recovered.length > 0 ? 'hybrid' : 'ai';
      } else {
        aiFallbackReason = 'AI returned 0 contacts; used Smart Local Engine.';
      }
    } catch (err) {
      aiFallbackReason = err instanceof Error ? err.message : 'AI extraction failed; used Smart Local Engine.';
      console.warn('[SmartContactParser] AI fallback to heuristic:', aiFallbackReason);
    }
  }

  const rows = finalizePreviewRows(finalExtracted, defaultCountryCode, defaultCategory, existingPhones);
  const detectedCategories = Array.from(
    new Set(rows.map((r) => r.service_interest).filter(Boolean))
  ).sort();

  return {
    rows,
    meta: {
      engine,
      provider_used: providerUsed,
      model_used: modelUsed,
      ai_fallback_reason: aiFallbackReason,
      detected_categories: detectedCategories,
      default_country_code: defaultCountryCode,
      chunks_processed: chunksProcessed,
    },
  };
}

export async function smartParseTabularRows(
  records: Record<string, unknown>[],
  options: SmartParseOptions = {}
): Promise<SmartParseResult> {
  const defaultCountryCode = options.defaultCountryCode ?? '92';
  const defaultCategory = options.defaultCategory?.trim() || 'General Lead';
  const existingPhones = options.existingPhones ?? new Set<string>();

  const extracted = parseTabularRecordsSmart(records, defaultCategory);

  // If tabular parsing found nothing (e.g. a single-column messy CSV/XLSX), serialize rows as raw text and run smartParseRawText!
  if (extracted.length === 0 && records.length > 0) {
    const flattened = records
      .map((r) => Object.values(r).map((v) => String(v ?? '').trim()).filter(Boolean).join(' | '))
      .filter(Boolean)
      .join('\n');
    if (flattened) {
      return smartParseRawText(flattened, options);
    }
  }

  const rows = finalizePreviewRows(extracted, defaultCountryCode, defaultCategory, existingPhones);
  const detectedCategories = Array.from(
    new Set(rows.map((r) => r.service_interest).filter(Boolean))
  ).sort();

  return {
    rows,
    meta: {
      engine: 'structured',
      provider_used: null,
      model_used: null,
      ai_fallback_reason: null,
      detected_categories: detectedCategories,
      default_country_code: defaultCountryCode,
      chunks_processed: 1,
    },
  };
}
