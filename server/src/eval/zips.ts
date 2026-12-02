/**
 * The AI summary eval set: the 5 Phase 0 fixture ZIPs plus 10 chosen to cover the branches the
 * prompt has to handle. Facts are captured once into server/test/fixtures/eval/<zip>.json
 * (`npm run eval:capture -w server`); the eval itself runs offline from those files.
 */
export const EVAL_ZIPS: { zip: string; why: string }[] = [
  { zip: '10025', why: 'fixture; large city (Manhattan Upper West Side), NY respiratory is statewide, age caveat off' },
  { zip: '59317', why: 'fixture; rural Montana (Broadus), mixed county/state respiratory scopes' },
  { zip: '48104', why: 'fixture; college town (Ann Arbor), age caveat on, many flagged measures' },
  { zip: '42223', why: 'fixture; military base (Fort Campbell, KY), age caveat on, mixed PLACES releases' },
  { zip: '48106', why: 'fixture; PO-box ZIP with no ZCTA: must be skipped as no_zcta' },
  { zip: '19102', why: 'Philadelphia Center City: PA older PLACES release, statewide respiratory, age caveat on' },
  { zip: '00601', why: 'Adjuntas, Puerto Rico: no PLACES measures and no CDC respiratory data' },
  { zip: '57104', why: 'Sioux Falls, SD: hidden state average (FOODINSECU footnote)' },
  { zip: '32162', why: 'The Villages, FL: retirement community; BP/diabetes higher, so the age caveat must stay off' },
  { zip: '85351', why: 'Sun City, AZ: second retirement community (older population, higher checkups)' },
  { zip: '78521', why: 'Brownsville, TX: very high uninsured rate (41.6%) on the border' },
  { zip: '60623', why: 'Chicago (Little Village / North Lawndale): large city, high uninsured, higher chronic disease' },
  { zip: '94110', why: 'San Francisco Mission District: large city, lower chronic disease rates' },
  { zip: '57770', why: 'Pine Ridge, SD: rural tribal area, many large differences, hidden SD state average' },
  { zip: '38646', why: 'Marks, MS (Quitman County): rural Delta, very high blood pressure and diabetes' },
];
