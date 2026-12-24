/**
 * The words the people search knows: other ways of saying the same thing, for jobs, trades,
 * industries, schools and places, and at the end the small words of a request. General vocabulary
 * only, and nothing about any one account.
 *
 * Every form is looked for in people's profiles, never in their names, and each one costs query
 * time, so none may bring in people who were not meant. "Vet" finds veterinarians, but nobody
 * who asks for a veterinarian means an army vet, so that goes one way.
 *
 * All of it is lower-case words, with no other marks than accents. A leaf, like
 * `search-tokens.ts`: it imports nothing.
 */

/** Each finds all the others in its group. */
export const SAME_WORK: ReadonlyArray<readonly string[]> = [
  // Running things
  ["ceo", "chief executive officer", "chief executive"],
  ["cfo", "chief financial officer"],
  ["cio", "chief information officer"],
  ["ciso", "chief information security officer"],
  ["cmo", "chief marketing officer"],
  ["coo", "chief operating officer"],
  ["cro", "chief revenue officer"],
  ["cto", "chief technology officer", "chief technical officer"],
  ["chro", "chief human resources officer"],
  ["vp", "vice president"],
  ["svp", "senior vice president"],
  ["evp", "executive vice president"],
  ["founder", "cofounder", "co founder", "entrepreneur"],
  ["business owner", "shop owner", "store owner", "proprietor", "shopkeeper"],
  ["chairman", "chairwoman", "chairperson"],
  ["board member", "board director"],
  ["exec", "executive"],
  ["senior", "sr"],

  // Business and money
  ["accountant", "accounting", "cpa", "certified public accountant", "chartered accountant", "bookkeeper"],
  ["venture capital", "vc", "venture capitalist", "investor"],
  ["private equity", "pe"],
  ["investment banker", "investment banking"],
  ["financial advisor", "financial adviser", "financial planner", "wealth manager", "wealth management"],
  ["mortgage broker", "loan officer"],
  ["mergers and acquisitions", "mergers acquisitions", "m a"],
  ["consultant", "consulting", "consultancy"],
  ["recruiter", "headhunter", "recruiting", "recruitment", "talent acquisition", "sourcer", "staffing"],
  ["human resources", "hr", "people operations", "people ops", "personnel"],
  ["procurement", "purchasing", "strategic sourcing"],
  ["supply chain", "logistics"],
  ["event planner", "event manager", "event coordinator", "event organizer", "meeting planner", "event planning"],
  ["operations", "ops"],
  ["data analyst", "data analytics"],
  ["freelancer", "freelance", "self employed"],
  ["intern", "internship", "trainee"],

  // Selling and telling
  ["business development", "bizdev", "biz dev", "business developer"],
  ["customer success", "client success", "csm"],
  ["customer support", "customer service", "customer care", "help desk", "helpdesk"],
  ["customer experience", "cx"],
  ["sales engineer", "solutions engineer", "solutions consultant"],
  ["public relations", "pr", "publicist", "media relations", "press officer"],
  ["communications", "comms"],
  ["advertising", "ads", "adtech"],
  ["search engine optimization", "search engine optimisation", "seo"],
  ["paid search", "ppc", "pay per click", "search engine marketing"],
  ["growth hacker", "growth marketer", "growth marketing"],
  ["influencer", "content creator", "youtuber"],
  ["ecommerce", "e commerce", "online retail"],

  // Software
  ["programmer", "coder", "developer", "software engineer", "software developer", "swe"],
  ["frontend", "front end"],
  ["backend", "back end"],
  ["fullstack", "full stack"],
  ["site reliability", "sre", "devops"],
  ["system administrator", "systems administrator", "sysadmin"],
  ["cybersecurity", "cyber security", "information security", "infosec", "security engineer"],
  ["data scientist", "data science"],
  ["machine learning", "ml", "deep learning"],
  ["artificial intelligence", "ai"],
  ["natural language processing", "nlp"],
  ["large language model", "large language models", "llm", "generative ai", "genai"],
  ["retrieval augmented generation", "rag"],
  ["database administrator", "dba"],
  ["quality assurance", "qa", "software tester", "software testing", "test engineer", "sdet"],
  ["user experience", "ux"],
  ["user interface", "ui"],
  ["ux designer", "ui designer", "product designer", "interaction designer", "user experience designer"],
  ["crypto", "cryptocurrency", "blockchain", "web3", "bitcoin"],
  ["software as a service", "saas"],
  ["virtual reality", "vr"],
  ["technology", "tech"],

  // Science and engineering
  ["research and development", "r d"],
  ["mathematician", "mathematics", "math", "maths"],
  ["statistician", "statistics"],
  ["physicist", "physics"],
  ["chemist", "chemistry"],
  ["biotech", "biotechnology", "life sciences"],
  ["pharma", "pharmaceutical", "pharmaceuticals"],
  ["medtech", "medical device", "medical devices"],
  ["renewable energy", "renewables", "clean energy", "cleantech", "solar energy"],
  ["semiconductor", "semiconductors", "chip design"],
  ["robotics", "robot", "robots"],

  // Law and government
  ["lawyer", "attorney", "counsel", "solicitor", "barrister", "litigator", "legal"],
  ["paralegal", "legal assistant"],
  ["intellectual property", "ip"],
  ["civil servant", "civil service", "public servant", "public sector", "government"],
  ["lobbyist", "government affairs", "government relations", "public affairs"],
  ["urban planner", "city planner", "town planner", "urban planning"],
  ["diplomat", "ambassador", "foreign service", "diplomacy"],

  // Teaching and care for people
  ["teacher", "educator", "instructor", "tutor", "schoolteacher"],
  ["professor", "lecturer", "faculty", "academic", "academia"],
  ["school principal", "headteacher", "head teacher", "headmaster"],
  ["librarian", "library"],
  ["phd", "doctorate", "doctoral"],
  ["mba", "master of business administration"],
  ["alumni", "alum", "alums", "alumnus", "alumna"],
  ["edtech", "education technology"],
  ["social worker", "social work", "caseworker", "case worker"],
  ["therapist", "psychotherapist", "counselor", "counsellor", "psychotherapy", "mental health"],
  ["priest", "pastor", "reverend", "vicar", "clergy", "chaplain"],
  ["nonprofit", "non profit", "not for profit", "ngo", "charity"],
  ["nanny", "babysitter", "childcare", "child care", "au pair", "daycare"],
  ["caregiver", "carer", "care worker", "home care"],

  // Medicine
  ["nurse", "nursing", "rn"],
  ["dentist", "dental", "dentistry", "orthodontist"],
  ["veterinarian", "veterinary", "animal doctor"],
  ["pharmacist", "pharmacy"],
  ["optometrist", "optician", "eye doctor", "ophthalmologist"],
  ["physical therapist", "physiotherapist", "physical therapy", "physiotherapy", "physio"],
  ["pediatrician", "paediatrician", "pediatrics", "paediatrics"],
  ["surgeon", "surgery", "surgical"],
  ["midwife", "doula", "obstetrician"],
  ["paramedic", "emt", "ambulance"],
  ["nutritionist", "dietitian", "dietician", "nutrition"],
  ["massage therapist", "masseuse", "masseur"],

  // Arts and media
  ["journalist", "reporter", "correspondent", "journalism", "columnist"],
  ["graphic designer", "graphic design", "visual designer"],
  ["interior designer", "interior design", "interior decorator"],
  ["filmmaker", "film maker", "film director", "movie director", "cinematographer"],
  ["movie", "movies", "film", "films", "cinema"],
  ["videographer", "video producer", "video editor", "video production"],
  ["animator", "animation", "motion designer", "motion graphics"],
  ["theater", "theatre"],
  ["television", "tv"],
  ["singer", "vocalist"],
  ["composer", "songwriter"],
  ["music producer", "record producer", "sound engineer", "audio engineer"],
  ["gaming", "video games", "game", "games", "esports"],
  ["translator", "interpreter", "translation"],
  ["fashion", "apparel", "clothing"],
  ["jeweler", "jeweller", "jewelry", "jewellery", "goldsmith"],
  ["ceramicist", "potter", "pottery", "ceramics"],

  // Food, travel and the home
  ["chef", "cook", "culinary"],
  ["baker", "bakery", "pastry chef", "patisserie"],
  ["bartender", "barman", "mixologist"],
  ["restaurateur", "restaurant owner", "restaurant", "restaurants"],
  ["winemaker", "winery", "vineyard", "vintner"],
  ["brewer", "brewery", "brewing", "beer"],
  ["hotelier", "hotel", "hotels", "hospitality"],
  ["travel agent", "travel agency", "tour operator", "tourism"],
  ["flight attendant", "cabin crew", "air hostess"],
  ["pilot", "aviator", "aviation"],
  ["gardener", "landscaper", "landscaping", "horticulture", "gardening"],
  ["cleaner", "janitor", "housekeeper", "cleaning", "housekeeping"],
  ["florist", "floristry", "flower shop"],
  ["hairdresser", "hairstylist", "hair stylist", "barber", "hair salon"],
  ["makeup artist", "beautician", "cosmetologist", "esthetician"],
  ["personal trainer", "fitness trainer", "fitness coach", "fitness instructor"],
  ["funeral director", "undertaker", "mortician"],

  // Trades, transport and safety
  ["realtor", "real estate agent", "real estate broker", "estate agent"],
  ["real estate developer", "property developer"],
  ["carpenter", "carpentry", "joiner", "woodworker", "woodworking", "cabinetmaker", "furniture maker"],
  ["builder", "construction", "general contractor", "homebuilder"],
  ["electrician", "electrical contractor"],
  ["bricklayer", "stonemason", "masonry"],
  ["blacksmith", "metalworker", "metalworking"],
  ["handyman", "handywoman", "home repair"],
  ["heating and cooling", "hvac", "air conditioning"],
  ["mechanic", "auto mechanic", "auto repair", "car repair"],
  ["tailor", "seamstress", "dressmaker", "tailoring"],
  ["farmer", "farming", "agriculture", "agricultural", "agtech", "rancher"],
  ["truck driver", "trucker", "lorry driver", "trucking"],
  ["taxi driver", "cab driver", "chauffeur"],
  ["postman", "mailman", "mail carrier"],
  ["police officer", "policeman", "policewoman", "police", "law enforcement"],
  ["firefighter", "fireman", "fire department"],
  ["private investigator", "private detective"],

  // Industries
  ["financial technology", "fintech"],
  ["telecommunications", "telecom", "telecoms", "telco"],
  ["consumer packaged goods", "cpg", "fmcg", "consumer goods"],
  ["digital health", "healthtech", "health tech"],
  ["startup", "startups", "start up"],
  ["defense", "defence"],

  // Known from
  ["colleague", "coworker", "co worker", "teammate", "workmate"],
  ["roommate", "flatmate", "housemate"],
  ["neighbor", "neighbour"],

  // Schools people mostly shorten
  ["massachusetts institute of technology", "mit"],
  ["california institute of technology", "caltech"],
  ["carnegie mellon", "cmu"],
  ["new york university", "nyu"],
  ["university of california los angeles", "ucla"],
  ["university of southern california", "usc"],
  ["university of california san diego", "uc san diego", "ucsd"],
  ["university of pennsylvania", "upenn"],
  ["university of illinois", "uiuc"],
  ["university of michigan", "umich"],
  ["university of virginia", "uva"],
  ["university of north carolina", "unc"],
  ["georgia institute of technology", "georgia tech", "gatech"],
  ["harvard business school", "hbs"],
  ["london school of economics", "lse"],
  ["london business school", "lbs"],
  ["university college london", "ucl"],
  ["indian institute of technology", "iit"],
  ["national university of singapore", "nus"],
  ["technical university of munich", "tu munich", "tum"],
  ["rhode island school of design", "risd"],
  ["arizona state", "asu"],
  ["brigham young", "byu"],
  // Not a place, whatever its first two words are.
  ["new york times", "nyt"],
];

/**
 * Forms of one word, each of which finds the others. For the words whose ending cannot simply be
 * cut, since what is left starts another word: "found" of "founder" is also in "foundation".
 *
 * A form is listed where whoever has it is, or was, what the word says: someone who "directed two
 * films". A contract manager is no contractor, trade marketing is no trading, and "selling" is no
 * form of "sales", or a best-selling author would be in sales.
 */
export const SAME_ROOT: ReadonlyArray<readonly string[]> = [
  // Listed with the jobs as well. Here its forms are looked for even where "alumni" is a small word.
  ["alum", "alums", "alumna", "alumni", "alumnus"],
  ["author", "authors", "authored", "coauthor"],
  ["bike", "bikes", "biking", "biker", "bikers"],
  ["build", "builds", "building", "built"],
  ["center", "centers", "centre", "centres"],
  ["contractor", "contractors", "contracting", "contracted"],
  ["counselor", "counselors", "counsellor", "counseling", "counselling", "counseled"],
  ["county", "counties"],
  ["director", "directors", "directing", "directs", "directed"],
  ["dive", "dives", "diving", "diver", "divers"],
  ["founder", "founders", "founded", "founding", "cofounded"],
  ["facility", "facilities"],
  ["gene", "genes", "genetic", "genetics", "genomics"],
  // "New graduates" is asked for by "graduates" alone, and most write "New grad".
  ["grad", "grads", "graduate", "graduates", "graduated"],
  ["hike", "hikes", "hiked", "hiking", "hiker", "hikers"],
  ["hire", "hires", "hired", "hiring"],
  ["houses", "housing"],
  ["intern", "interns", "interned", "interning", "internship", "internships"],
  ["inventory", "inventories"],
  ["jog", "jogs", "jogging", "jogger", "joggers"],
  ["knit", "knits", "knitting", "knitter", "knitters"],
  ["marketing", "marketer", "marketers", "marketed"],
  ["miner", "miners", "mining"],
  ["nurse", "nurses", "nursing"],
  ["operator", "operators", "operates"],
  ["party", "parties"],
  ["pastor", "pastors", "pastoral"],
  ["physics", "physicist", "physicists"],
  ["plan", "plans", "planning", "planner", "planned"],
  ["policy", "policies"],
  ["producer", "producers", "produced", "produces", "producing"],
  ["reporter", "reporters", "reported"],
  ["rower", "rowers", "rowing"],
  ["sales", "salespeople", "salesperson", "salesman", "salesmen", "saleswoman", "saleswomen"],
  ["sew", "sews", "sewing", "sewn"],
  ["singer", "singers", "singing", "sing", "sings"],
  ["ski", "skis", "skiing", "skier", "skiers"],
  ["story", "stories"],
  ["study", "studies", "studied", "studying"],
  ["supply", "supplies"],
  ["surf", "surfs", "surfing", "surfer", "surfers"],
  ["swim", "swims", "swimming", "swimmer", "swimmers"],
  ["trader", "traders", "trading", "traded", "trades"],
];

/**
 * The name of a craft, for whoever does it. Before another word it only says of what kind that one
 * is: law students are students, and Comedy Central is a firm. Not acting, which is as often what
 * a CEO is for now.
 */
export const CRAFTS: Readonly<Record<string, readonly string[]>> = {
  activism: ["activist"],
  arbitration: ["arbitrator"],
  architecture: ["architect"],
  athletics: ["athlete"],
  baking: ["baker", "bakery", "pastry chef"],
  butchery: ["butcher"],
  comedy: ["comedian", "standup"],
  curation: ["curator"],
  entrepreneurship: ["entrepreneur", "founder"],
  gymnastics: ["gymnast"],
  history: ["historian"],
  illustration: ["illustrator"],
  law: ["lawyer", "attorney", "counsel", "legal", "solicitor", "barrister"],
  litigation: ["litigator"],
  mediation: ["mediator"],
  narration: ["narrator"],
  negotiation: ["negotiator"],
  optometry: ["optometrist", "optician"],
  philosophy: ["philosopher"],
  poetry: ["poet"],
  prosecution: ["prosecutor"],
  sculpture: ["sculptor"],
  therapy: ["therapist", "psychotherapist", "counselor", "counsellor"],
};

/** Each finds the forms listed for it, which do not find it. */
export const WIDER_WORK: Readonly<Record<string, readonly string[]>> = {
  ...CRAFTS,
  accounting: ["auditor"],
  actor: ["actress", "theater"],
  actress: ["actor"],
  ai: ["machine learning", "llm"],
  artist: ["painter", "sculptor", "illustrator"],
  athlete: ["olympian", "sports"],
  "artificial intelligence": ["machine learning", "llm"],
  auditor: ["audit"],
  // Two jobs shorten to each of these.
  cpo: ["chief product officer", "chief people officer"],
  pm: ["product manager", "project manager"],
  gp: ["general practitioner", "general partner"],
  // Both are too many other things to look for: accounts receivable, "bi-weekly".
  ar: ["augmented reality"],
  bi: ["business intelligence"],
  // Not found by "builder", since in most titles it only says how someone is employed.
  contractor: ["builder", "construction"],
  climate: ["sustainability", "renewable energy", "cleantech", "environmental"],
  cloud: ["aws", "azure", "gcp"],
  code: ["programmer", "software engineer", "developer"],
  coding: ["programming", "software engineer", "developer"],
  comedian: ["comedy", "standup"],
  cop: ["police"],
  curator: ["museum", "gallery"],
  // A principal investigator is a scientist.
  detective: ["police", "private investigator", "criminal investigator"],
  drummer: ["drums"],
  doctor: ["physician", "surgeon", "clinician", "pediatrician", "general practitioner", "cardiologist"],
  economist: ["economics"],
  education: ["teacher", "teaching", "edtech"],
  finance: ["financial", "banking", "investment"],
  graduate: ["alumni", "alum"],
  guitarist: ["guitar"],
  healthcare: ["health", "medical", "hospital", "clinical", "medicine"],
  investing: ["venture capital", "vc", "private equity"],
  it: ["information technology"],
  media: ["journalism", "news", "broadcasting", "television", "publishing"],
  medical: ["healthcare", "medicine", "clinical", "physician"],
  medicine: ["medical", "physician", "healthcare"],
  military: ["army", "navy", "air force", "marines", "armed forces", "veteran"],
  musician: ["music", "guitarist", "pianist", "singer", "drummer", "violinist"],
  philanthropy: ["foundation", "charity", "nonprofit"],
  photographer: ["photojournalist"],
  pianist: ["piano"],
  physician: ["doctor", "clinician", "medical doctor", "surgeon"],
  politician: ["politics", "senator", "congressman", "congresswoman", "mayor"],
  politics: ["political", "public policy", "government"],
  press: ["journalist", "reporter", "journalism", "media", "news", "newspaper"],
  "product designer": ["ux"],
  "product manager": ["pm"],
  "project manager": ["pm", "program manager"],
  property: ["real estate"],
  psychologist: ["therapist"],
  realtor: ["real estate"],
  scientist: ["researcher", "biologist", "chemist", "physicist"],
  researcher: ["scientist"],
  secretary: ["executive assistant", "personal assistant", "administrative assistant"],
  sell: ["sales"],
  soldier: ["army", "military", "marines"],
  space: ["aerospace", "satellite"],
  sustainability: ["climate", "environmental"],
  tester: ["qa", "quality assurance", "test engineer", "sdet"],
  vet: ["veterinarian", "veterinary"],
  violinist: ["violin"],
  veteran: ["military", "army", "navy", "marines"],
  writer: ["author", "novelist", "copywriter", "blogger", "screenwriter"],
  author: ["writer", "novelist"],
  "wedding planner": ["event planner"],
  "yoga teacher": ["yoga instructor"],
  // By their full names where a place has the short one: British Columbia, and Cambridge in Massachusetts.
  "ivy league": ["harvard", "yale", "princeton university", "columbia university", "cornell university", "dartmouth college"],
  oxbridge: ["oxford university", "university of oxford", "cambridge university", "university of cambridge"],
};

/** Other names of one place. */
export const SAME_PLACE: ReadonlyArray<readonly string[]> = [
  ["new york", "new york city", "nyc", "ny", "manhattan", "brooklyn"],
  ["san francisco", "sf", "san fran"],
  ["washington dc", "dc", "district of columbia"],
  ["philadelphia", "philly"],
  ["new orleans", "nola"],
  ["salt lake city", "slc"],
  ["indianapolis", "indy"],
  ["saint louis", "st louis"],
  ["saint paul", "st paul"],
  ["hong kong", "hk"],
  ["bangalore", "bengaluru"],
  ["mumbai", "bombay"],
  ["kyiv", "kiev"],
  ["ho chi minh", "saigon"],
  ["united arab emirates", "uae"],
  ["netherlands", "holland"],
  ["czech republic", "czechia"],
  // As written there
  ["bogota", "bogotá"],
  ["cologne", "köln"],
  ["krakow", "kraków"],
  ["medellin", "medellín"],
  ["montreal", "montréal"],
  ["munich", "münchen"],
  ["quebec", "québec"],
  ["sao paulo", "são paulo"],
  ["zurich", "zürich"],
];

/**
 * States and provinces as people write them after a town. Most are something else as well ("a CA
 * for my taxes", "VA benefits", "Sarah Chen, MD"), so they are only looked up after a town ("Boston
 * MA", "Cambridge, MA") and after "in", "from", "near" and "around", and are a guess even there.
 * Without those that are small words ("in OR", "ME", "ON") and those that more often mean another
 * thing in all of these ("in AR", "in MS", "in QC"). Florida, New Jersey, New York and Texas never
 * do. They are places wherever they stand, listed among those too, and a guess only after a town or
 * a word that we do not know ("Buffalo NY", "Deloitte NY").
 */
export const SHORT_STATES: Readonly<Record<string, string>> = {
  az: "arizona", bc: "british columbia", ca: "california", co: "colorado", ct: "connecticut", fl: "florida",
  ga: "georgia", ia: "iowa", il: "illinois", ks: "kansas", ky: "kentucky", ma: "massachusetts", md: "maryland",
  mi: "michigan", mn: "minnesota", mo: "missouri", nc: "north carolina", ne: "nebraska", nh: "new hampshire",
  nj: "new jersey", nm: "new mexico", nv: "nevada", ny: "new york", oh: "ohio", pa: "pennsylvania",
  ri: "rhode island", sc: "south carolina", tn: "tennessee", tx: "texas", ut: "utah", va: "virginia",
  vt: "vermont", wa: "washington state", wi: "wisconsin", wv: "west virginia",
};

/**
 * The places people name for a wider one. Most profiles hold only a city, so whoever asks for
 * people in Texas is asking for Austin and Dallas too. Six at most, the largest first, and none
 * that is mostly somebody's school (Berkeley, Princeton) or another word (Mobile, Reading).
 */
export const PLACES_IN: Readonly<Record<string, readonly string[]>> = {
  // Parts of the United States
  "bay area": ["san francisco", "oakland", "san jose", "palo alto", "mountain view", "menlo park"],
  "silicon valley": ["san jose", "palo alto", "mountain view", "menlo park", "sunnyvale", "santa clara"],
  "east bay": ["oakland", "fremont", "walnut creek"],
  "southern california": ["los angeles", "san diego", "irvine", "santa monica", "long beach", "pasadena"],
  socal: ["los angeles", "san diego", "irvine", "santa monica", "long beach", "pasadena"],
  "northern california": ["san francisco", "sacramento", "oakland", "san jose", "palo alto"],
  norcal: ["san francisco", "sacramento", "oakland", "san jose", "palo alto"],
  "west coast": ["los angeles", "san francisco", "seattle", "san diego", "portland", "california"],
  "east coast": ["new york", "boston", "philadelphia", "washington dc", "miami", "atlanta"],
  "new england": ["boston", "massachusetts", "connecticut", "vermont", "maine", "new hampshire"],
  "pacific northwest": ["seattle", "portland", "oregon", "boise", "tacoma", "spokane"],
  midwest: ["chicago", "detroit", "minneapolis", "columbus", "indianapolis", "milwaukee"],
  southeast: ["atlanta", "miami", "charlotte", "nashville", "orlando", "raleigh"],
  "research triangle": ["raleigh", "durham", "chapel hill"],
  "twin cities": ["minneapolis", "saint paul", "st paul"],
  "tri state": ["new york", "new jersey", "connecticut"],
  dfw: ["dallas", "fort worth"],
  "fort worth": ["dfw"],
  la: ["los angeles", "santa monica", "hollywood"],
  "los angeles": ["santa monica", "hollywood"],
  // States
  arizona: ["phoenix", "tucson", "scottsdale", "tempe"],
  california: ["los angeles", "san francisco", "san diego", "san jose", "oakland", "sacramento"],
  colorado: ["denver", "boulder", "fort collins"],
  connecticut: ["hartford", "new haven", "stamford"],
  fl: ["florida", "miami", "orlando", "tampa", "jacksonville"],
  florida: ["miami", "orlando", "tampa", "jacksonville", "fort lauderdale"],
  georgia: ["atlanta", "savannah"],
  hawaii: ["honolulu", "maui", "oahu"],
  idaho: ["boise"],
  illinois: ["chicago"],
  indiana: ["indianapolis"],
  iowa: ["des moines", "cedar rapids"],
  kentucky: ["louisville", "lexington"],
  louisiana: ["new orleans", "baton rouge"],
  maryland: ["baltimore", "bethesda", "annapolis"],
  massachusetts: ["boston", "somerville", "worcester"],
  michigan: ["detroit", "ann arbor", "grand rapids"],
  minnesota: ["minneapolis", "saint paul", "st paul"],
  missouri: ["saint louis", "st louis", "kansas city"],
  nebraska: ["omaha"],
  nevada: ["las vegas", "reno"],
  "new jersey": ["nj", "newark", "hoboken", "jersey city"],
  nj: ["new jersey", "newark", "hoboken", "jersey city"],
  "new mexico": ["albuquerque", "santa fe"],
  "north carolina": ["charlotte", "raleigh", "durham", "asheville", "greensboro"],
  ohio: ["columbus", "cleveland", "cincinnati", "toledo", "dayton"],
  oklahoma: ["tulsa"],
  oregon: ["portland", "eugene"],
  pennsylvania: ["philadelphia", "pittsburgh"],
  "south carolina": ["charleston", "greenville"],
  tennessee: ["nashville", "memphis", "knoxville", "chattanooga"],
  texas: ["austin", "dallas", "houston", "san antonio", "fort worth", "el paso"],
  tx: ["texas", "austin", "dallas", "houston", "san antonio", "fort worth"],
  utah: ["salt lake city", "provo", "park city"],
  virginia: ["richmond", "arlington", "alexandria"],
  "washington state": ["seattle", "bellevue", "tacoma", "spokane", "redmond"],
  wisconsin: ["milwaukee", "madison"],
  // Countries
  us: ["usa", "united states", "new york", "san francisco", "los angeles", "chicago"],
  usa: ["united states", "new york", "san francisco", "los angeles", "chicago"],
  "united states": ["usa", "new york", "san francisco", "los angeles", "chicago"],
  america: ["usa", "united states", "new york", "san francisco", "los angeles", "chicago"],
  canada: ["toronto", "vancouver", "montreal", "ottawa", "calgary", "waterloo"],
  mexico: ["guadalajara", "monterrey", "cdmx"],
  uk: ["united kingdom", "london", "england", "scotland", "manchester", "edinburgh"],
  "united kingdom": ["uk", "london", "england", "scotland", "manchester", "edinburgh"],
  britain: ["uk", "united kingdom", "london", "england", "scotland", "manchester"],
  england: ["london", "manchester", "bristol", "leeds", "liverpool", "sheffield"],
  scotland: ["edinburgh", "glasgow", "aberdeen"],
  wales: ["cardiff", "swansea"],
  ireland: ["dublin", "cork", "galway", "belfast"],
  france: ["paris", "lyon", "marseille", "toulouse", "bordeaux"],
  germany: ["berlin", "munich", "hamburg", "frankfurt", "cologne", "stuttgart"],
  austria: ["vienna", "graz", "salzburg"],
  switzerland: ["zurich", "geneva", "basel", "lausanne"],
  netherlands: ["amsterdam", "rotterdam", "utrecht", "eindhoven", "the hague"],
  belgium: ["brussels", "antwerp", "ghent"],
  spain: ["madrid", "barcelona", "valencia", "seville"],
  portugal: ["lisbon", "porto"],
  italy: ["rome", "milan", "turin", "florence", "naples"],
  greece: ["athens", "thessaloniki"],
  sweden: ["stockholm", "gothenburg", "uppsala"],
  denmark: ["copenhagen", "aarhus"],
  norway: ["oslo", "bergen", "trondheim"],
  finland: ["helsinki", "espoo"],
  poland: ["warsaw", "krakow", "wroclaw", "gdansk"],
  "czech republic": ["prague", "brno"],
  hungary: ["budapest"],
  romania: ["bucharest"],
  ukraine: ["kyiv", "kiev", "lviv"],
  russia: ["moscow", "saint petersburg"],
  turkey: ["istanbul", "ankara", "izmir"],
  israel: ["tel aviv", "jerusalem", "haifa"],
  uae: ["dubai", "abu dhabi"],
  "saudi arabia": ["riyadh", "jeddah"],
  egypt: ["cairo"],
  morocco: ["casablanca", "marrakech", "rabat"],
  nigeria: ["lagos", "abuja", "ibadan"],
  ghana: ["accra", "kumasi"],
  kenya: ["nairobi", "mombasa"],
  "south africa": ["johannesburg", "cape town", "durban", "pretoria"],
  india: ["bangalore", "bengaluru", "mumbai", "delhi", "hyderabad", "chennai"],
  pakistan: ["karachi", "lahore", "islamabad"],
  china: ["beijing", "shanghai", "shenzhen", "guangzhou", "hangzhou"],
  taiwan: ["taipei"],
  japan: ["tokyo", "osaka", "kyoto", "yokohama"],
  korea: ["seoul", "busan"],
  thailand: ["bangkok", "chiang mai", "phuket"],
  vietnam: ["ho chi minh", "saigon", "hanoi"],
  indonesia: ["jakarta", "bali"],
  malaysia: ["kuala lumpur", "penang"],
  philippines: ["manila", "cebu"],
  australia: ["sydney", "melbourne", "brisbane", "perth", "adelaide", "canberra"],
  "new zealand": ["auckland", "wellington", "christchurch"],
  brazil: ["sao paulo", "rio de janeiro", "brasilia"],
  argentina: ["buenos aires"],
  chile: ["santiago"],
  colombia: ["bogota", "medellin"],
  peru: ["lima"],
  // Parts of the world
  europe: ["london", "paris", "berlin", "amsterdam", "dublin", "madrid"],
  "eastern europe": ["warsaw", "prague", "budapest", "bucharest", "kyiv", "krakow"],
  scandinavia: ["stockholm", "copenhagen", "oslo", "sweden", "denmark", "norway"],
  nordics: ["stockholm", "copenhagen", "oslo", "helsinki"],
  benelux: ["amsterdam", "brussels", "luxembourg", "netherlands", "belgium"],
  baltics: ["tallinn", "riga", "vilnius"],
  "middle east": ["dubai", "tel aviv", "riyadh", "istanbul", "doha", "abu dhabi"],
  africa: ["lagos", "nairobi", "cairo", "johannesburg", "cape town", "accra"],
  "west africa": ["lagos", "accra", "abuja", "dakar", "nigeria", "ghana"],
  "east africa": ["nairobi", "kampala", "kigali", "addis ababa", "dar es salaam", "kenya"],
  "north africa": ["cairo", "casablanca", "tunis", "algiers"],
  asia: ["singapore", "tokyo", "hong kong", "shanghai", "seoul", "mumbai"],
  apac: ["singapore", "tokyo", "hong kong", "shanghai", "seoul", "sydney"],
  "southeast asia": ["singapore", "jakarta", "bangkok", "manila", "ho chi minh", "kuala lumpur"],
  "south asia": ["mumbai", "bangalore", "delhi", "karachi", "dhaka", "colombo"],
  "latin america": ["sao paulo", "mexico city", "buenos aires", "bogota", "santiago", "lima"],
  latam: ["sao paulo", "mexico city", "buenos aires", "bogota", "santiago", "lima"],
  "south america": ["sao paulo", "rio de janeiro", "buenos aires", "bogota", "santiago", "lima"],
};

// The small words of a request. `search-cues.ts` says how they are read.

/** The words of asking for someone, which say nothing about who. These are not looked for. */
export const REQUEST_FILLER: ReadonlySet<string> = new Set([
  "advice", "anyone", "anybody", "best", "connect", "contact", "contacts", "find", "help",
  "intro", "introduce", "introduction", "know", "looking", "meet", "need", "network",
  "people", "person", "please", "recommend", "show", "someone", "somebody", "suggest",
  "talk", "want", "work", "works",
]);

/**
 * Words that mostly say nothing: said of any job, company or place, of asking, or joining a
 * sentence together. Each is also part of some name or title ("Via", "Associated Bank",
 * "experience designer"), so they are looked for lightly rather than dropped.
 */
export const GENERAL_WORDS: ReadonlySet<string> = new Set([
  // Asking
  "connected", "connecting", "connection", "connections", "finding", "helped", "helpful",
  "helping", "helps", "introductions", "intros", "knew", "meeting", "meets", "met", "needed",
  "needs", "recommendation", "recommendations", "recommended", "suggestion", "suggestions",
  "talking", "wanted", "wants", "worked", "working",
  // Getting hold of someone, and what for.
  "answer", "answers", "ask", "asking", "chat", "chatting", "discuss", "feedback", "get", "got",
  "learn", "look", "looks", "name", "question", "questions", "reach", "remember", "see", "seeking",
  "speak", "speaks", "tell", "think", "trying", "understand", "understands",
  // Someone good at it, or fond of it.
  "able", "enjoy", "enjoys", "good", "great", "interested", "knowledgeable", "like", "likes",
  "love", "loves", "relevant", "right", "skilled", "top", "useful", "willing", "worth",
  // Whoever it is.
  "called", "everybody", "everyone", "folks", "guys", "individuals", "list", "named", "nobody",
  "whoever", "whos",
  // Any job, company or place
  "associated", "attended", "attends", "background", "based", "companies", "company", "degree",
  "department", "doing", "done", "employee", "employees", "employer", "employers", "experience",
  "experienced", "expert", "expertise", "experts", "firm", "firms", "goes", "going", "gone",
  "graduated", "handles", "industries", "industry", "involved", "job", "jobs", "joined", "lived",
  "lives", "located", "organisation", "organisations", "organization", "organizations", "position", "positions",
  "profession", "professionals", "region", "related", "responsible", "role", "roles", "sector",
  "specialise", "specialised", "specialises", "specialising", "specialize", "specialized",
  "specializes", "specializing", "studied", "team", "use", "uses", "using", "went", "years",
  "about", "actually", "after", "again", "all", "already", "also", "always", "am", "among",
  "another", "any", "anything", "anywhere", "because", "before", "between", "both", "currently",
  "during", "each", "either", "else", "elsewhere", "even", "ever", "every", "everything", "few",
  "he", "her", "here", "him", "his", "into", "just", "kind", "kinds", "lately", "lot", "lots",
  "many", "maybe", "might", "more", "most", "much", "must", "near", "nearby", "not", "now",
  "often", "only", "other", "others", "own", "perhaps", "previously", "really", "recently",
  "regarding", "several", "she", "some", "something", "somewhere", "sort", "sorts", "still", "stuff", "such",
  "than", "then", "there", "thing", "things", "through", "today", "too", "until", "usually",
  "very", "via", "while", "within", "without",
]);

/** Who a request asks for when it asks for nobody in particular: "who should I talk to", "any good introductions?" */
export const ANYONE: ReadonlySet<string> = new Set([
  "anybody", "anyone", "connection", "connections", "intro", "introduction", "introductions", "intros", "people",
  "person", "recommendation", "recommendations", "somebody", "someone", "suggestion", "suggestions", "who", "whom",
]);
/**
 * What such a request is made of besides the words of asking and the smallest ones: ways of being
 * in touch, how good and how soon. They say nothing of who is meant only where nothing else in the
 * request does, since a coffee roaster is somebody in particular.
 */
export const SAYS_NOT_WHO: ReadonlySet<string> = new Set([
  "approach", "ask", "asking", "back", "call", "catch", "chat", "chatting", "discuss", "email", "focus", "follow", "get",
  "grab", "helpful", "helping", "invite", "message", "phone", "ping", "prioritize", "question", "questions", "reach",
  "reaching", "reconnect", "see", "speak", "speaking", "talking", "text", "touch", "up", "write",
  "breakfast", "coffee", "dinner", "drink", "drinks", "lunch",
  "able", "available", "free", "good", "great", "interesting", "relevant", "right", "top", "useful", "valuable",
  "worth", "worthwhile",
  "afternoon", "currently", "day", "days", "evening", "first", "later", "moment", "month", "morning", "next", "now",
  "soon", "time", "today", "tomorrow", "tonight", "week", "weekend", "year",
  "actually", "also", "another", "any", "anything", "else", "ever", "just", "maybe", "might", "more", "most", "much",
  "must", "new", "other", "others", "out", "really", "some", "something", "still", "such", "then", "there", "thing", "things",
  "goal", "goals", "networking", "plans", "priorities", "project", "projects",
]);
/** Small words that do say who after all: a place or an employer follows, or it is over: "who did I have coffee with". */
export const SAYS_WHO: ReadonlySet<string> = new Set(["at", "did", "from", "had", "in", "near", "was", "were", "where"]);

/** General words that start no name even right after "at" or "left": "at another firm", "left recently". */
export const STARTS_NO_NAME: ReadonlySet<string> = new Set([
  "a", "after", "all", "already", "an", "another", "any", "before", "both", "each", "either", "elsewhere", "every", "few",
  "here", "lately", "many", "more", "most", "much", "now", "other", "others", "recently", "several", "some", "such", "that",
  "the", "there", "this", "today",
]);

export const DETERMINERS: ReadonlySet<string> = new Set(["a", "an", "any", "every", "some", "that", "the", "this"]);
export const PRONOUNS: ReadonlySet<string> = new Set(["he", "i", "it", "she", "that", "they", "this", "we", "which", "who", "you"]);
export const WHERE: ReadonlySet<string> = new Set(["around", "at", "by", "here", "in", "near", "nearby", "there"]);

/** General words only right after one of these: "the guy who", "who will be", "in charge". */
export const FILLER_AFTER: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["charge", new Set(["in"])],
  ["gal", DETERMINERS],
  ["girl", DETERMINERS],
  ["guy", DETERMINERS],
  ["lady", DETERMINERS],
  ["living", new Set(["a"])],
  ["man", DETERMINERS],
  ["may", PRONOUNS],
  ["one", new Set(["the"])],
  ["touch", new Set(["in"])],
  ["will", PRONOUNS],
  ["woman", DETERMINERS],
]);

/** The same, right before one of these: "lives in", and not "live music". */
export const FILLER_BEFORE: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["call", new Set(["about", "for", "if", "when"])],
  ["catch", new Set(["up"])],
  ["focus", new Set(["on"])],
  ["focused", new Set(["on"])],
  ["focuses", new Set(["on"])],
  ["focusing", new Set(["on"])],
  ["go", new Set(["to"])],
  ["live", WHERE],
  ["living", WHERE],
  ["out", new Set(["to"])],
  ["turn", new Set(["to"])],
]);

/** "The wine space", "the Boston area": after a field or a place these add little to it. */
export const KIND_OF_PLACE: ReadonlySet<string> = new Set(["area", "arena", "field", "scene", "space", "world"]);

/** Kept apart from `FTS_STOPWORDS` of `search-tokens.ts`, whose other readers already ignore words this short. */
export const SHORT_FILLER: ReadonlySet<string> = new Set([
  "or", "if", "so", "us", "no", "up", "as", "by",
]);

/** Words of asking that can be all there is of a name: "Contact" is a company. */
export const NAMES_ALONE: ReadonlySet<string> = new Set(["best", "connect", "contact", "network", "show", "work", "works"]);
/** Words of asking that nobody and nothing is called. The others are also names: "Mark Best", "Help Scout". */
export const NEVER_A_NAME: ReadonlySet<string> = new Set([
  "anybody", "anyone", "contacts", "introduce", "introduction", "please", "recommend", "somebody", "someone", "suggest",
]);
/** "Find designers" is asking, and "Ann Need" is a name. */
export const STARTS_ASKING: ReadonlySet<string> = new Set(["find", "know", "need", "want"]);
/** Beside a company these are more often what is asked of it: "who at Quill works in sales". */
export const VERBS_OF_ASKING: ReadonlySet<string> = new Set(["find", "know", "looking", "meet", "need", "want", "work", "works"]);
/** "Works for", "went to", "lives in" and "moved to": the verb decides what the next word means. */
export const WORKING: ReadonlySet<string> = new Set(["intern", "interned", "work", "worked", "working", "works"]);
export const GOING: ReadonlySet<string> = new Set(["go", "goes", "going", "gone", "went"]);
export const STUDYING: ReadonlySet<string> = new Set(["graduated", "studied"]);
/** "Tufts grads", and "graduates of Tufts". */
export const ALUMNI: ReadonlySet<string> = new Set([
  "alum", "alumna", "alumni", "alumnus", "alums", "grad", "grads", "graduate", "graduates",
]);
/** Said of graduates, and of nobody's school: "new grads", "recent Tufts grads". */
export const DESCRIBES_GRADUATES: ReadonlySet<string> = new Set([
  "current", "experienced", "fellow", "fresh", "future", "good", "great", "helpful", "interested", "local", "new",
  "recent", "relevant", "skilled", "top", "useful", "young",
]);
/** Beside a place these make a school of it: "Boston College", "the University of Texas". */
export const KINDS_OF_SCHOOL: ReadonlySet<string> = new Set(["college", "school", "university"]);
/** What someone graduated from or with, and a school only with its name: "college grads". */
export const KIND_OF_DEGREE: ReadonlySet<string> = new Set([
  ...KINDS_OF_SCHOOL, "bachelor", "bachelors", "degree", "doctoral", "master", "masters", "mba", "phd", "undergrad",
  "undergraduate",
]);
export const EMPLOYEES: ReadonlySet<string> = new Set(["employee", "employees"]);
export const EMPLOYERS: ReadonlySet<string> = new Set(["companies", "employers", "firms", "organisations", "organizations"]);
export const LIVING: ReadonlySet<string> = new Set(["based", "live", "lived", "lives", "living", "located"]);
export const MOVING: ReadonlySet<string> = new Set(["moved", "moving", "relocated", "relocating"]);

/** Said of somewhere people no longer are, as "used to" and "left" can be. */
export const NO_LONGER: ReadonlySet<string> = new Set(["ex", "former", "formerly", "previously"]);
/** At the end these say the same of everything before them: "who was at Harper before?" */
export const NO_LONGER_LAST: ReadonlySet<string> = new Set(["before", "formerly", "previously"]);
export const NOT_A_VERB_AFTER: ReadonlySet<string> = new Set(["at", "for", "from", "in", "of", "on", "the", "to"]);
/** What comes after one of these is true today. */
export const TODAY: ReadonlySet<string> = new Set(["currently", "now", "that", "which", "who"]);
/** "Former manager" says how the user knows someone, and may well be in their notes. */
export const KNOWN_FROM: ReadonlySet<string> = new Set([
  "boss", "classmate", "client", "colleague", "coworker", "flatmate", "manager", "neighbor", "neighbour", "roommate",
  "teammate",
]);
/**
 * These say which part of the place that follows: "central London". When none does they are part
 * of a name, as of Northern Trust. Northeastern and Northwestern are left out, being schools.
 */
export const PART_OF_PLACE: ReadonlySet<string> = new Set([
  "central", "coastal", "downtown", "east", "eastern", "greater", "inner", "lower", "mainland", "metro", "metropolitan",
  "midtown", "north", "northeast", "northern", "northwest", "outer", "rural", "south", "southern", "southwest", "suburban",
  "upper", "upstate", "uptown", "west", "western",
]);
/** What is said of a word holds past these: "at the University of Sterling", "in greater Boston". */
export const JOINING: ReadonlySet<string> = new Set(["a", "an", "and", "both", "either", "greater", "of", "or", "the"]);
/** The words inside a name that a name may also start or end without. */
export const OF_THE: ReadonlySet<string> = new Set(["of", "the"]);

/** Ends in "s" without being a plural, or not of the word it would be: securities are traded, and security is not. */
export const NOT_PLURAL: ReadonlySet<string> = new Set(["news", "physics", "sales", "securities"]);

/**
 * What is left of these without their ending starts other words: "office", "Juniper", "mental".
 * The forms of them that this misses are in `SAME_ROOT`.
 */
export const KEEPS_ENDING: ReadonlySet<string> = new Set([
  "barber", "builder", "cancer", "career", "center", "contractor", "corner", "counsellor", "counselor", "county",
  "creator", "customer", "director", "engineer", "facility", "flower", "former", "founder", "house", "housing",
  "inventory", "junior", "mentor", "nursing", "officer", "operator", "party", "pastor", "plane", "policy", "producer",
  "reporter", "security", "senior", "server", "shower", "singer", "state", "store", "story", "study", "summer",
  "supply", "tailor", "trade", "trader", "trading",
]);
/** These start other words as they are: "doctorate", "mechanical", "production", "startup", "Portland". */
export const WHOLE_WORDS: ReadonlySet<string> = new Set([
  "author", "band", "bill", "build", "camp", "card", "care", "cast", "cell", "dive", "diver", "doctor", "engine",
  "form", "gene", "hand", "intern", "land", "mark", "market", "mechanic", "nurse", "office", "opera", "part",
  "partner", "physics", "pipe", "plan", "port", "post", "product", "road", "rock", "sales", "shop", "sign", "star",
  "surf", "trip", "unit", "week", "wind", "word",
]);
/** What people do for a living, whose other forms go without the "e": "driver", "managing", "written". */
export const VERBS_IN_E: ReadonlySet<string> = new Set([
  "compose", "curate", "dance", "donate", "drive", "manage", "massage", "restore", "skate", "write",
]);
/**
 * Those of both lists that are looked for without their ending all the same, as they always were:
 * "directors" finds "Art Direction", and DirecTV with it. What is found only like that starts like
 * the word and is no form of it, so it comes after everyone who has one.
 */
export const FOUND_BY_START: ReadonlySet<string> = new Set([
  "author", "builder", "contractor", "director", "house", "housing", "market", "partner", "physics", "reporter", "sales",
  "shop", "trade", "trader", "trading",
]);
