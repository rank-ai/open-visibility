/*
 * Company names that are also everyday words. A name on this list needs more
 * proof than a match (see detect.ts). Set "alsoAWord" on a company to override it.
 */
export const COMMON_WORDS = new Set(
  `affirm align alloy amazon amplitude apple arc arrow asana atlas away base beacon bench bill bird bolt box branch
  brave bridge bright buffer calm canvas capital carbon chain chase chime circle clay clear close cloud coda column compass
  copper craft cursor dash deel delta discover dome dove drift drip echo edge elastic element ember empower even
  expensify express fabric factor fast fathom fellow fidelity figure flow flex focus folk forge fork found frame framer front
  fuse gap gem glean grain grammar granite gusto habit harbor harness harvest harvey height hive hopper horizon hover human
  hyper ideal impact indeed intercom iron ivy jasper jet justice key kind lattice layer lead leap lever light linear link
  loom loop luminance lush magic make mango match maven mercury merge meta method mint mirror mode modern monarch monday
  monster motion mural native nest noble node noom notion nova oak oasis off omni on opal open oracle orange orbit origin
  oscar otter outreach oxygen pace pages palm panda patch peak pilot pioneer pitch pivot plaid plain plan planet play podium
  point pointer polar post power prime prism privy profound progress public pulse quest quip ramp range rank rapid raven ray
  reach ready recall relay render replay retool ring rise river robin rocket root rover rudder safe sage sail salt scale scout
  seed segment sense sentry serve shell shift ship sift signal simple slack slate slice smart snap snowflake solid sonar
  sonic source spark spellbook splash spot sprig spring sprout square stable stack star stream stride strike stripe sublime
  summit sunday surge sweep swift switch swipe table target teal tempo tide toast together torch tower trace track trade
  trail triple true trust turn twist unity upside vanguard vault vector verse vertex vibe visa vision vista volt wave way
  whale whole wise wish wonder wood word work worth yeti zebra zoom`.split(/\s+/),
);
