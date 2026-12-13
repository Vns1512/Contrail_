'use strict';
// Name / text screening for Contrail.
// Used for usernames, guest callsigns in online rooms, and published course text.
// It is a safety net, not a guarantee: no automatic filter catches everything.
// Extra words can be added without code changes via the BLOCKED_WORDS env var (comma separated).

let matcher = null;
try {
  const { RegExpMatcher, englishDataset, englishRecommendedTransformers } = require('obscenity');
  matcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });
} catch (e) {
  console.warn('[moderation] The "obscenity" package is not installed - only the small built-in list is active. Run: npm install');
}

// Innocent words that contain letter sequences filters often trip over (the "Scunthorpe problem").
const ALLOWED = ['penistone', 'shiitake', 'mishit', 'dickson', 'dickinson', 'dickens', 'cockpit', 'cockburn', 'cockerel', 'cockatoo',
  'hancock', 'peacock', 'scunthorpe', 'nazir', 'nazim', 'nazia', 'nazif', 'nazar', 'nazareth', 'nazarene', 'cumbria', 'cumberland'];
const ALLOWED_RE = new RegExp(ALLOWED.join('|'), 'gi');

// Always blocked when they appear anywhere in a name (after removing spaces/symbols and undoing 1337-speak).
const SUBSTR = ['hitler', 'heilhitler', 'nazi', 'kkk', 'whitepower', 'whitepride', 'holocaust', 'swastika', 'jihad', 'alqaeda', 'terrorist',
  'killyourself', 'suicide', 'selfharm', 'paedo', 'pedophile', 'paedophile', 'molest', 'childporn', 'cocaine', 'heroin',
  'spastic', 'bumboy', 'sandnigg', 'raghead', 'wetback'];
// Blocked only when they are a whole word in the name (so "torpedo", "grape", "method" are fine).
const TOKENS = ['kys', 'kms', 'pedo', 'rape', 'isis', 'nonce', 'groomer', 'loli', 'shota', 'incel', 'meth', 'spaz', 'mong', 'paki', 'pakis', 'gyppo',
  'spic', 'spick', 'coon', 'gook', 'gooks'];
// Names players must not take (impersonating the team).
const RESERVED_EXACT = ['admin', 'administrator', 'moderator', 'mod', 'staff', 'support', 'contrail', 'developer', 'dev', 'owner', 'system',
  'root', 'server', 'official', 'null', 'undefined', 'anonymous'];
const RESERVED_TOKENS = ['admin', 'administrator', 'moderator', 'staff', 'support', 'official', 'owner', 'developer'];
const RESERVED_CONTAINS = ['contrailstaff', 'contrailofficial', 'contrailteam', 'contrailsupport', 'contrailadmin', 'contrailmod', 'officialcontrail'];
const EXTRA = String(process.env.BLOCKED_WORDS || '').split(',').map(s => s.trim().toLowerCase().replace(/[^a-z]/g, '')).filter(Boolean);
// Used only if the "obscenity" package is missing.
const FALLBACK = ['fuck', 'shit', 'cunt', 'bitch', 'nigg', 'fagg', 'whore', 'slut', 'porn', 'dick', 'cock', 'pussy', 'twat', 'wank', 'retard', 'bastard'];

const LEET = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '@': 'a', '$': 's', '!': 'i', '+': 't' };
const stripAllowed = s => String(s).replace(ALLOWED_RE, ' ');

function variants(text) {
  const t = stripAllowed(text);
  return [t, t.replace(/_/g, ''), t.replace(/_/g, ' '), t.replace(/[0-9_\s]/g, '')];
}
function lists(text) {
  const raw = stripAllowed(text).toLowerCase();
  const mapped = raw.replace(/[013457@$!+]/g, c => LEET[c]);
  const mappedL = mapped.replace(/i/g, 'l').replace(/[|]/g, 'l');           // "1" can also stand for "l"
  const mappedL2 = raw.replace(/1/g, 'l').replace(/[03457@$!+]/g, c => LEET[c]);
  return {
    raw, mapped,
    squashRaw: raw.replace(/[^a-z]/g, ''),
    squashMapped: mapped.replace(/[^a-z]/g, ''),
    squashAlt: mappedL2.replace(/[^a-z]/g, ''),
    tokens: new Set(raw.split(/[^a-z]+/).concat(mapped.split(/[^a-z]+/), mappedL2.split(/[^a-z]+/)).filter(Boolean))
  };
}

function isInappropriate(text) {
  const t = String(text == null ? '' : text);
  if (!t.trim()) return false;
  if (matcher) { if (variants(t).some(v => matcher.hasMatch(v))) return true; }
  const L = lists(t);
  const subs = SUBSTR.concat(EXTRA, matcher ? [] : FALLBACK);
  if (subs.some(w => L.squashRaw.includes(w) || L.squashMapped.includes(w) || L.squashAlt.includes(w))) return true;
  if (t.replace(/\D/g, '').includes('1488')) return true;
  for (const w of TOKENS) if (L.tokens.has(w)) return true;
  return false;
}

// Phone numbers, e-mail addresses and links: not allowed in names, course titles or descriptions.
function hasPersonalDetails(text) {
  const t = String(text == null ? '' : text);
  return (t.match(/\d/g) || []).length >= 9 || /[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(t) || /(https?:\/\/|www\.|\b[\w-]+\.(com|net|org|gg|io|co\.uk|ly|me|tv)\b)/i.test(t);
}
function isUnsuitableText(text) { return isInappropriate(text) || hasPersonalDetails(text); }

// Returns null when the username is fine, otherwise { code, message }.
function checkUsername(name) {
  const n = String(name || '');
  const digits = n.replace(/\D/g, '');
  if (digits.length >= 7) return { code: 'phone', message: 'Please do not put phone numbers or other personal details in your username.' };
  const L = lists(n);
  if (RESERVED_EXACT.includes(n.toLowerCase().replace(/_/g, ''))) return { code: 'reserved', message: 'That username is reserved. Please choose a different one.' };
  if (RESERVED_TOKENS.some(w => L.tokens.has(w)) || RESERVED_CONTAINS.some(w => L.squashRaw.includes(w) || L.squashMapped.includes(w))) return { code: 'reserved', message: 'That username is reserved. Please choose a different one.' };
  if (isInappropriate(n)) return { code: 'inappropriate', message: 'That username is not allowed. Please choose a friendlier one.' };
  return null;
}
// For guest callsigns: keep it if it is fine, otherwise use the fallback.
function safeName(name, fallback) {
  const n = String(name || '').trim();
  if (!n || isUnsuitableText(n)) return fallback;
  const r = checkUsername(n.replace(/[^A-Za-z0-9_]/g, ''));
  return r && r.code === 'reserved' ? fallback : n;
}
module.exports = { isInappropriate, hasPersonalDetails, isUnsuitableText, checkUsername, safeName };
