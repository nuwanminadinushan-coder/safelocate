// Number metadata that is derivable from the number itself (no tracking).
// Carrier = the operator the number block was ORIGINALLY allocated to.
// It can differ if the number was ported. Extend these tables for more countries.

export const CARRIER_PREFIXES = {
  LK: { // Sri Lanka mobile prefixes (national significant number)
    '70': 'Mobitel (SLT-Mobitel)',
    '71': 'Mobitel (SLT-Mobitel)',
    '72': 'Hutch',
    '74': 'Dialog',
    '75': 'Airtel',
    '76': 'Dialog',
    '77': 'Dialog',
    '78': 'Hutch',
  },
};

export const AREA_CODES = {
  LK: { // Sri Lanka fixed-line area codes → region
    '11': 'Colombo', '21': 'Jaffna', '23': 'Mannar', '24': 'Vavuniya',
    '25': 'Anuradhapura', '26': 'Trincomalee', '27': 'Polonnaruwa',
    '31': 'Negombo', '32': 'Chilaw', '33': 'Gampaha', '34': 'Kalutara',
    '35': 'Kegalle', '36': 'Avissawella', '37': 'Kurunegala', '38': 'Panadura',
    '41': 'Matara', '45': 'Ratnapura', '47': 'Hambantota', '51': 'Hatton',
    '52': 'Nuwara Eliya', '54': 'Nawalapitiya', '55': 'Badulla', '57': 'Bandarawela',
    '63': 'Ampara', '65': 'Batticaloa', '66': 'Matale', '67': 'Kalmunai',
    '81': 'Kandy', '91': 'Galle',
  },
};

export const TYPE_LABELS = {
  MOBILE: 'Mobile',
  FIXED_LINE: 'Landline',
  FIXED_LINE_OR_MOBILE: 'Landline or mobile',
  TOLL_FREE: 'Toll-free',
  PREMIUM_RATE: 'Premium rate',
  SHARED_COST: 'Shared cost',
  VOIP: 'VoIP',
  PERSONAL_NUMBER: 'Personal number',
  PAGER: 'Pager',
  UAN: 'Universal access',
  VOICEMAIL: 'Voicemail',
};

export function carrierFor(country, nsn) {
  const table = CARRIER_PREFIXES[country];
  if (!table) return null;
  for (let len = 4; len >= 1; len--) {
    const hit = table[nsn.slice(0, len)];
    if (hit) return hit;
  }
  return null;
}

export function regionFor(country, nsn, type) {
  if (type === 'MOBILE') return null; // mobile numbers are not tied to a region
  const table = AREA_CODES[country];
  if (!table) return null;
  for (let len = 4; len >= 1; len--) {
    const hit = table[nsn.slice(0, len)];
    if (hit) return hit;
  }
  return null;
}

export function flagEmoji(cc) {
  return cc.toUpperCase().replace(/./g, (c) => String.fromCodePoint(127397 + c.charCodeAt(0)));
}
