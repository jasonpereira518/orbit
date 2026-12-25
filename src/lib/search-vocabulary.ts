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
  ["data engineer", "data engineering"],
  ["user research", "user researcher", "ux research", "ux researcher"],
  ["computer vision", "image recognition"],
  ["speech recognition", "voice recognition"],
  ["self driving", "autonomous vehicles", "autonomous driving", "driverless"],
  ["electric vehicle", "electric vehicles", "ev", "evs"],
  ["internet of things", "iot"],
  ["drone", "drones", "uav"],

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
  ["judge", "magistrate", "judiciary"],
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
  ["speech therapist", "speech therapy", "speech pathologist", "speech language pathologist"],
  ["occupational therapist", "occupational therapy"],
  ["gynecologist", "gynaecologist", "ob gyn", "obgyn"],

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
  ["violinist", "violin", "fiddler", "fiddle"],
  ["cellist", "cello"],
  ["flutist", "flautist", "flute"],
  ["saxophonist", "saxophone", "sax"],
  ["screenwriter", "scriptwriter", "screenwriting"],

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
  ["truck driver", "trucker", "lorry driver", "trucking", "haulage"],
  ["taxi driver", "cab driver", "chauffeur"],
  ["postman", "mailman", "mail carrier"],
  ["police officer", "policeman", "policewoman", "police", "law enforcement"],
  ["firefighter", "fireman", "fire department"],
  ["private investigator", "private detective"],

  ["bouncer", "doorman", "door supervisor", "security guard"],
  ["bodyguard", "close protection"],
  ["surveyor", "surveying"],

  // Industries
  ["financial technology", "fintech"],
  ["lending", "loan", "loans"],
  ["compliance", "regulation", "regulatory", "regulator"],
  ["data protection", "data privacy"],
  ["nursing home", "care home", "assisted living"],
  ["waste management", "recycling"],
  ["telecommunications", "telecom", "telecoms", "telco"],
  ["consumer packaged goods", "cpg", "fmcg", "consumer goods"],
  ["digital health", "healthtech", "health tech"],
  ["startup", "startups", "start up"],
  ["defense", "defence"],

  // Known from
  ["colleague", "coworker", "co worker", "teammate", "workmate", "worked together"],
  ["classmate", "schoolmate", "studied together"],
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
  chatbot: ["conversational ai"],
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
  veteran: ["military", "army", "navy", "marines"],
  writer: ["author", "novelist", "copywriter", "blogger", "screenwriter"],
  author: ["writer", "novelist"],
  "wedding planner": ["event planner"],
  "yoga teacher": ["yoga instructor"],
  beer: ["homebrewing", "homebrewer"],
  brewing: ["homebrewing", "homebrewer"],
  blog: ["blogger", "blogging"],
  freight: ["haulage", "trucking", "logistics"],
  privacy: ["data protection"],
  trucking: ["freight"],
  lending: ["mortgage"],
  piano: ["pianist"],
  relative: ["my cousin", "my uncle", "my aunt", "my nephew", "my niece"],
  shrink: ["therapist", "psychologist", "psychiatrist", "psychotherapist"],
  // A kind of company, and the ones everybody knows. None that people have for other reasons: many
  // were met on LinkedIn, sell on Amazon or run ads on Google.
  airline: ["aviation", "airlines", "airways"],
  payments: ["payment processing", "stripe", "paypal", "adyen"],
  "grocery store": ["supermarket", "grocery"],
  "hotel chain": ["hotels", "hospitality"],
  "hotel group": ["hotels", "hospitality"],
  supermarket: ["grocery"],
  // Who does fitness for a living works at a gym, but anybody may have been met at one.
  gym: ["fitness", "health club"],
  vegetarian: ["vegan", "plant based"],
  // A kind of school, and the ones everybody knows.
  "art school": ["risd", "parsons school of design", "pratt institute", "calarts", "school of visual arts", "rhode island school of design"],
  "business school": ["mba", "wharton", "insead", "harvard business school", "london business school", "kellogg school"],
  conservatory: ["juilliard", "berklee", "curtis institute", "royal academy of music"],
  hbcu: ["howard university", "spelman", "morehouse", "hampton university", "tuskegee"],
  "music school": ["juilliard", "berklee", "conservatory", "curtis institute", "royal academy of music"],
  // By their full names where a place has the short one: British Columbia, and Cambridge in Massachusetts.
  "ivy league": ["harvard", "yale", "princeton university", "columbia university", "cornell university",
    "dartmouth college"],
  oxbridge: ["oxford university", "university of oxford", "cambridge university", "university of cambridge"],
};

/**
 * What people need or have, for whoever sees to it: a wardrobe is built by a carpenter, and a dog
 * that limps is taken to a vet. Before another word these only say of what kind that one is, as the
 * name of a craft does: a tax lawyer is a lawyer. Each row is a field, with what is asked for first.
 * Whoever sees to it is looked for in titles, fields and tags, so nothing here is only in notes,
 * nor anything that is mostly somebody else's job: "owner" (of a product), "garage" (parking),
 * "painter" (of houses, for who draws). Where only a few jobs are, those are in `SOMEBODY_ELSES_JOB`.
 * What `describes` somebody is still asked for by "who is a bookworm", where "who is pregnant" and
 * "who has a dog" ask for no midwife and no vet.
 */
export const NEEDS: ReadonlyArray<readonly [asked: readonly string[], who: readonly string[], describes?: "describes"]> = [
  // The home
  [["bookcase", "bookshelf", "bookshelves", "cupboard", "furniture", "shelves", "shelving", "staircase", "wardrobe",
    "woodwork"],
    ["carpenter", "joiner", "joinery", "cabinetmaker", "woodworker"]],
  [["bathroom", "drain", "faucet", "fix a tap", "pipe", "sink", "toilet", "water leak"], ["plumber", "plumbing"]],
  [["boiler", "radiator"], ["plumber", "plumbing", "heating engineer", "hvac"]],
  [["fuse box", "light switch", "rewiring", "wiring"], ["electrician", "electrical contractor"]],
  [["gutter", "roof"], ["roofer", "roofing"]],
  [["repaint", "wallpaper"], ["house painter", "painting contractor"]],
  [["decorate my flat", "decorate my home", "decorate my house", "home decor", "redecorate"],
    ["interior designer", "interior design", "interior decorator"]],
  [["blueprint", "design a house", "floor plan"], ["residential architect", "architecture firm"]],
  [["garden", "lawn", "yard"], ["gardener", "landscaper", "landscaping"]],
  [["attic", "basement", "loft", "remodel", "remodeling", "renovate", "renovation"],
    ["construction", "general contractor", "home builder", "house builder", "carpenter"]],
  [["change the lock", "door lock", "key cut", "locked out of my flat", "locked out of my house"], ["locksmith"]],
  [["fix thing", "odd job"], ["handyman", "handywoman", "home repair", "carpenter"]],
  [["clean my flat", "clean my home", "clean my house", "maid"], ["cleaner", "cleaning", "housekeeper", "janitor"]],
  [["cattle", "cow", "livestock"], ["farmer", "farming", "rancher", "agriculture"]],
  [["bed bug", "termites", "wasps"], ["pest control", "exterminator"]],
  [["dishwasher", "dryer", "fridge", "oven", "washing machine"], ["appliance repair", "handyman"]],
  [["move house", "moving company", "removals"], ["mover", "moving company", "removals", "relocation"]],
  [["apartment", "buy a home", "buy a house", "first home", "house hunting", "landlord", "new flat", "rent a flat",
    "rent a place", "sell my home", "sell my house"],
    ["realtor", "real estate", "estate agent", "letting agent", "property manager"]],
  [["house price", "housing"], ["real estate", "realtor", "estate agent"]],

  // Cars and getting about
  [["brakes", "car", "gearbox", "oil change", "tire", "tyre"],
    ["mechanic", "auto repair", "car repair", "garage owner", "automotive technician"]],
  [["aeroplane", "aircraft", "airplane", "fly a plane", "fly plane"],
    ["airline pilot", "commercial pilot", "helicopter pilot", "private pilot", "aviator", "aviation"]],
  [["parcel"], ["courier", "delivery driver", "logistics", "shipping"]],
  [["book a holiday", "book a trip", "plan a holiday", "plan a trip", "plan a vacation", "planning a trip", "plan my trip"],
    ["travel agent", "travel agency", "travel advisor", "tour operator"]],

  // Money
  [["tax", "taxes", "tax return"], ["accountant", "tax advisor", "tax adviser", "cpa", "bookkeeper", "accounting"]],
  [["keep my book", "keep our book", "keep the book", "do my book", "do our book", "do the book", "invoice", "payroll"],
    ["bookkeeper", "accountant", "accounting"]],
  [["pension", "retirement", "savings"],
    ["financial advisor", "financial adviser", "financial planner", "wealth manager", "wealth management"]],
  [["mortgage"], ["mortgage broker", "loan officer", "lending"]],
  [["funding", "fundraise", "fund my startup", "pitch deck", "raise a round", "raise capital", "raise funding",
    "raise money", "seed funding", "seed money", "seed round", "term sheet"],
    ["investor", "venture capital", "vc", "venture capitalist"]],
  [["insurance"], ["insurer", "underwriter", "actuary"]],
  [["inflation", "interest rate", "recession"], ["economist", "economics"]],
  [["fraud", "money laundering", "scam"], ["risk analyst", "fraud analyst", "anti money laundering", "aml", "compliance"]],
  [["import export", "tariff"], ["international trade", "customs", "logistics", "supply chain"]],
  [["stock market", "stocks and shares"], ["trader", "stockbroker", "equity research", "portfolio manager"]],

  // The law
  [["evicted", "eviction", "lawsuit", "review a contract", "review my contract", "sued", "suing"],
    ["lawyer", "attorney", "solicitor", "litigation", "litigator"]],
  [["custody battle", "divorce", "prenup"],
    ["family lawyer", "family law", "divorce lawyer", "lawyer", "attorney", "solicitor"]],
  [["probate", "write a will", "write my will"], ["estate planning", "lawyer", "attorney", "solicitor"]],
  [["copyright", "patent", "trademark"], ["intellectual property", "ip lawyer", "lawyer", "attorney"]],
  [["a visa", "green card", "immigration", "my visa", "student visa", "work permit", "work visa"],
    ["immigration lawyer", "immigration attorney", "immigration"]],

  // Work
  [["cover letter", "find a job", "find me a job", "get a job", "job hunt", "job hunting", "job search", "my cv",
    "my resume"],
    ["recruiter", "recruiting", "talent acquisition", "headhunter", "career coach"]],
  [["pay rise"], ["human resources", "hr", "people operations", "compensation"]],
  [["own business", "own company", "start a business", "start a company", "their own business", "their own company"],
    ["founder", "cofounder", "co founder", "entrepreneur", "business owner"], "describes"],

  // Health
  [["dog", "kitten", "pet", "puppy"], ["veterinarian", "veterinary", "animal hospital"]],
  // "Cat" alone is a name as well.
  [["cat doctor", "doctor for my cat", "doctor for my dog", "doctor for my pet", "dog doctor", "my cat", "our cat",
    "pet doctor", "sick cat"],
    ["veterinarian", "veterinary", "animal hospital"]],
  [["teeth", "tooth", "toothache"], ["dentist", "dental", "orthodontist"]],
  [["eyesight", "my glasses", "new glasses"], ["optometrist", "optician", "ophthalmologist"]],
  [["back pain", "bad back", "bad knee", "sore back", "sore knee", "sports injury"],
    ["physical therapist", "physiotherapist", "physio", "chiropractor", "osteopath"]],
  [["heart attack", "heart condition", "heart disease", "heart problem"],
    ["cardiologist", "cardiology", "cardiac"]],
  [["acne", "my skin", "rash", "skin problem"], ["dermatologist", "dermatology"]],
  [["cancer"], ["oncologist", "oncology"]],
  [["brain injury", "brain surgery", "brain tumor", "brain tumour"],
    ["neurologist", "neurosurgeon", "neurology", "neurosurgery"]],
  [["allergies", "allergy"], ["allergist", "immunologist", "immunology"]],
  [["give birth", "pregnancy", "pregnant"], ["midwife", "obstetrician", "doula"]],
  [["medication", "prescription"], ["pharmacist", "pharmacy"]],
  [["anxiety", "depression"], ["therapist", "psychologist", "psychiatrist", "psychotherapist"]],
  [["diet", "eat better", "healthy eating", "lose weight", "weight loss"],
    ["nutritionist", "dietitian", "dietician", "nutrition"]],
  [["clinical trial", "drug approval", "fda approval"],
    ["clinical research", "regulatory affairs", "pharmaceutical", "biotech"]],
  [["vaccine"], ["immunologist", "epidemiologist", "virologist", "immunology", "epidemiology"]],
  [["elder care", "elderly parent"], ["caregiver", "carer", "home care", "nursing home"]],
  [["get fit", "get in shape", "workout"], ["personal trainer", "fitness trainer", "fitness coach", "gym", "fitness"]],

  // Children and studying
  [["exam prep", "homework", "math help", "sat prep"], ["tutor", "teacher", "tutoring"]],
  [["look after my kid", "mind my kid", "watch my kid"], ["nanny", "babysitter", "childcare", "daycare"]],
  [["college admission", "college application", "university application"],
    ["admissions", "college counselor"]],
  [["dissertation", "my thesis"], ["professor", "phd", "academic", "lecturer"]],

  // Food and parties
  [["birthday cake", "cake", "wedding cake"], ["bakery", "pastry chef", "patisserie", "cake decorator", "head baker"]],
  [["buffet", "catering", "dinner party"], ["caterer", "chef"]],
  [["recipe"], ["chef", "head baker"]],
  [["cocktail"], ["bartender", "mixologist"]],
  [["wine"], ["winemaker", "sommelier", "vintner", "vineyard"]],
  // Of a party that was, people ask who came to it.
  [["plan a party", "plan a wedding", "plan my wedding", "planning a wedding", "throw a party"],
    ["wedding planner", "event planner", "event manager", "event coordinator", "caterer"]],
  [["host an event", "organise an event", "organize an event", "plan an event", "run an event"],
    ["event planner", "event manager", "event coordinator", "event producer"]],
  [["bouquet", "flower"], ["florist", "flower shop", "floristry"]],
  [["engagement ring", "wedding ring"], ["jeweler", "jeweller", "jewelry", "jewellery", "goldsmith"]],

  // How one looks
  [["alteration", "wedding dress"], ["tailor", "seamstress", "dressmaker"]],
  [["haircut", "my hair"], ["hairdresser", "hairstylist", "hair stylist", "barber", "hair salon"]],

  // Computers
  [["homepage", "make a website", "web design", "website", "web site"],
    ["web developer", "web designer", "web development", "webmaster", "frontend"]],
  [["build an app", "make an app", "mobile app", "my app", "our app"],
    ["app developer", "mobile developer", "ios", "android", "software engineer"]],
  [["laptop", "my computer", "my printer", "wifi"], ["it support", "technical support", "help desk", "computer repair"]],
  [["data breach", "hacked", "hacking", "phishing"],
    ["cybersecurity", "information security", "security engineer", "penetration tester"]],
  [["downtime", "keep crashing", "keep going down", "outage", "site down", "site is down", "uptime"],
    ["site reliability", "sre", "devops", "system administrator"]],
  [["spreadsheet"], ["financial analyst", "data analyst", "business analyst", "accountant"]],
  [["online shop", "online store", "sell online"], ["ecommerce", "e commerce", "shopify", "online retail"]],
  [["churn"], ["growth", "customer success", "product analytics"]],
  [["user growth"], ["customer success", "product analytics"]],

  // Words, pictures and being heard of
  [["ad copy", "catchphrase", "slogan", "tagline"], ["copywriter", "copywriting"]],
  [["brochure", "business card", "design a flyer", "logo"],
    ["graphic designer", "graphic design", "brand designer", "visual designer", "illustrator"]],
  [["family photo", "headshot", "photo shoot", "photoshoot", "portrait", "take photo", "take picture", "wedding photo"],
    ["photographer", "photography"]],
  [["make a video", "promo video", "shoot a video", "video shoot"],
    ["videographer", "video producer", "video editor", "filmmaker"]],
  [["edit my book", "edit my essay", "proofread", "proofreading"],
    ["proofreader", "copyeditor", "copy editor", "book editor"]],
  [["narrate", "voiceover"], ["voice actor", "narrator", "voice artist"]],
  [["brand awareness", "promote my", "word out"], ["marketing", "marketer", "advertising", "branding"]],
  [["press coverage", "press release", "publicity"], ["public relations", "pr", "publicist", "communications"]],
  [["publish a book", "publish my book", "publish my novel"], ["publisher", "literary agent", "book editor", "author"]],
  [["screenplay"], ["screenwriter", "playwright", "scriptwriter"]],
  [["my speech"], ["speechwriter", "speech writer", "speaking coach"]],
  [["musical instrument", "play an instrument"], ["musician", "guitarist", "pianist", "violinist", "guitar", "piano"]],
  [["band"], ["musician", "guitarist", "drummer", "singer", "dj", "bassist"]],
  [["music"], ["musician", "singer", "guitarist", "pianist", "composer", "songwriter"]],

  // What people do for fun
  [["athletic", "sporty"], ["marathon", "triathlon", "tennis", "athlete", "soccer", "cycling"], "describes"],
  [["bookworm"], ["book club", "novels", "reading"], "describes"],
  [["camping", "outdoors", "outdoorsy"], ["hiking", "camping", "backpacking", "climbing", "kayaking"], "describes"],
  [["bicycle", "bike", "cycling"], ["cyclist", "cycling", "triathlon", "triathlete"]],
  [["bird", "birding", "birdwatching"], ["birder", "birdwatcher", "birdwatching", "ornithologist"]],
  [["boat", "sailing"], ["sailor", "sailing", "yacht", "skipper"]],
  [["bouldering", "climbing"], ["climber", "bouldering", "mountaineer", "mountaineering", "alpinist"]],
  [["choir"], ["choral", "chorister", "singer"]],
  [["dance", "dancing"], ["choreographer", "ballet", "ballerina"]],
  [["drawing", "painting", "sketching"], ["visual artist", "portrait painter", "illustrator"]],
  [["fishing"], ["angler", "angling", "fisherman"]],
  [["hiking", "trekking"], ["trekking", "backpacking", "mountaineering", "rambler"]],
  [["martial art", "self defence", "self defense"], ["karate", "judo", "jiu jitsu", "taekwondo", "boxing", "kickboxing"]],
  [["jogging", "marathon"], ["runner", "marathon", "marathons", "jogging", "triathlon"]],
  [["skiing", "snowboarding"], ["snowboarder", "snowboarding", "ski instructor"]],
  [["soccer"], ["footballer", "football"]],
  [["sport"], ["athlete", "olympian", "footballer"]],
  [["stargazing"], ["astronomer", "astronomy"]],

  // Whoever has the say, whatever the title is called there
  [["head of"], ["director", "lead", "vp", "vice president", "chief"], "describes"],
  [["director of", "vp of"], ["head of", "lead", "vp", "vice president", "chief"], "describes"],
  [["leadership"], ["head of", "director", "vp", "chief", "ceo", "founder"]],

  // What people who do such work are called behind their backs
  [["bean counter"], ["accountant", "accounting", "bookkeeper", "cpa", "finance"], "describes"],
  [["number cruncher", "number person"], ["statistician", "accountant", "finance", "actuary", "data analyst"], "describes"],
  [["money guy", "money person"], ["finance", "accountant", "cfo", "bookkeeper"], "describes"],
  [["computer person", "computer whiz", "it guy", "it person"],
    ["it support", "technical support", "system administrator", "help desk", "software engineer"], "describes"],

  // The word itself is one of asking.
  [["recommendation algorithm", "recommendation engine", "recommendation system"],
    ["recommender", "recommendation systems", "personalization"]],

  // The world
  [["carbon footprint", "green energy"], ["sustainability", "climate", "renewable energy", "cleantech", "environmental"]],
  [["earthquake", "fossil", "volcano"], ["geologist", "geology", "paleontologist", "seismologist"]],
  [["weather"], ["meteorologist", "meteorology"]],
  [["draw a map", "make a map"], ["cartographer", "cartography", "gis"]],
  [["burglary", "crime"], ["police", "detective", "criminologist"]],
  [["electricity", "energy"], ["utilities", "oil and gas", "renewables", "solar"]],
  [["electricity bill", "energy bill", "gas bill"], ["utilities", "oil and gas"]],
];

/**
 * Jobs that have a word of those above in their name and are somebody else's: an investor relations
 * manager invests in nothing. Each is left out for every need its word sees to, so none is here that
 * one of them does ask for: a ballet teacher helps with no homework, but with dancing.
 */
export const SOMEBODY_ELSES_JOB: readonly string[] = [
  "admissions nurse", "hospital admissions", "patient admissions", "district attorney", "chief petty officer", "crew chief",
  "fire chief", "data cleaning", "dry cleaner", "dry cleaning", "communications engineer", "communications technician",
  "emergency communications", "satellite communications", "unified communications", "wireless communications",
  "workers compensation", "code compliance", "safety compliance", "dog daycare", "casting director", "film director",
  "funeral director", "theater director", "theatre director", "death doula", "environmental services", "economic growth",
  "growth equity", "personal growth", "investor relations", "lead generation", "aircraft mechanic", "bike mechanic",
  "elevator mechanic", "maintenance mechanic", "animal nutrition", "army recruiter", "food runner", "production runner",
  "runner up", "art teacher", "dance teacher", "drama teacher", "music teacher", "pilates teacher", "swimming teacher",
  "yoga teacher", "beauty therapist", "language therapist", "massage therapist", "occupational therapist",
  "physical therapist", "radiation therapist", "respiratory therapist", "speech therapist", "energy trader",
  "credit underwriter", "loan underwriter", "mortgage underwriter",
];
const THEIR_WORDS = SOMEBODY_ELSES_JOB.map((job) => ` ${job} `);
/** Those that `one` who sees to a need is only a part of. */
export const partOfOtherJobs = (one: string): string[] =>
  SOMEBODY_ELSES_JOB.filter((job, i) => job !== one && THEIR_WORDS[i].includes(` ${one} `));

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
  "orange county": ["irvine", "anaheim", "santa ana", "newport beach", "costa mesa", "huntington beach"],
  "puget sound": ["seattle", "tacoma", "bellevue", "everett"],
  "upstate new york": ["buffalo", "rochester", "syracuse", "albany", "ithaca"],
  dfw: ["dallas", "fort worth"],
  "fort worth": ["dfw"],
  la: ["los angeles", "santa monica", "hollywood"],
  "los angeles": ["santa monica", "hollywood"],
  // States
  alabama: ["huntsville", "montgomery"],
  alaska: ["anchorage"],
  arkansas: ["little rock"],
  delaware: ["wilmington"],
  kansas: ["wichita", "topeka"],
  montana: ["missoula", "bozeman", "billings"],
  "new hampshire": ["nashua"],
  "north dakota": ["fargo", "bismarck"],
  "rhode island": ["providence"],
  "south dakota": ["sioux falls"],
  vermont: ["burlington"],
  wyoming: ["cheyenne", "jackson hole"],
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
  bangladesh: ["dhaka"],
  cambodia: ["phnom penh"],
  croatia: ["zagreb"],
  cuba: ["havana"],
  ecuador: ["quito", "guayaquil"],
  estonia: ["tallinn"],
  ethiopia: ["addis ababa"],
  iceland: ["reykjavik"],
  iran: ["tehran"],
  iraq: ["baghdad"],
  latvia: ["riga"],
  lebanon: ["beirut"],
  lithuania: ["vilnius"],
  nepal: ["kathmandu"],
  "puerto rico": ["san juan"],
  qatar: ["doha"],
  rwanda: ["kigali"],
  senegal: ["dakar"],
  serbia: ["belgrade"],
  slovakia: ["bratislava"],
  slovenia: ["ljubljana"],
  "sri lanka": ["colombo"],
  tanzania: ["dar es salaam"],
  tunisia: ["tunis"],
  uganda: ["kampala"],
  uruguay: ["montevideo"],
  venezuela: ["caracas"],
  // Parts of the world
  europe: ["london", "paris", "berlin", "amsterdam", "dublin", "madrid"],
  "eastern europe": ["warsaw", "prague", "budapest", "bucharest", "kyiv", "krakow"],
  scandinavia: ["stockholm", "copenhagen", "oslo", "sweden", "denmark", "norway"],
  nordics: ["stockholm", "copenhagen", "oslo", "helsinki"],
  benelux: ["amsterdam", "brussels", "luxembourg", "netherlands", "belgium"],
  baltics: ["tallinn", "riga", "vilnius"],
  "middle east": ["dubai", "tel aviv", "riyadh", "istanbul", "doha", "abu dhabi"],
  balkans: ["belgrade", "zagreb", "serbia", "croatia", "bulgaria", "slovenia"],
  caribbean: ["jamaica", "puerto rico", "san juan", "barbados", "trinidad", "dominican republic"],
  "central america": ["guatemala", "costa rica", "panama", "honduras", "el salvador", "nicaragua"],
  "central europe": ["vienna", "prague", "budapest", "warsaw", "munich", "zurich"],
  dach: ["germany", "austria", "switzerland", "berlin", "munich", "zurich"],
  "east asia": ["tokyo", "seoul", "shanghai", "beijing", "taipei", "hong kong"],
  "north america": ["canada", "usa", "united states", "mexico", "new york", "toronto"],
  oceania: ["australia", "new zealand", "sydney", "melbourne", "auckland", "brisbane"],
  "southern europe": ["madrid", "barcelona", "rome", "milan", "lisbon", "athens"],
  "western europe": ["london", "paris", "berlin", "amsterdam", "brussels", "dublin"],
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

/**
 * What the people of a place are called. Whoever says so of themselves comes first, and then
 * whoever lives there. Without what is a name as well ("Brit", "Dane", "Scot"), a verb ("polish")
 * or a language spoken everywhere, and without "New Yorkers", who are found by "York".
 */
export const PEOPLE_OF: ReadonlyArray<readonly [asked: readonly string[], place: string]> = [
  [["americans"], "usa"],
  [["argentine", "argentines", "argentinian"], "argentina"],
  [["australian", "australians", "aussie", "aussies"], "australia"],
  [["austrian", "austrians"], "austria"],
  [["belgian", "belgians"], "belgium"],
  [["bostonian", "bostonians"], "boston"],
  [["brazilian", "brazilians"], "brazil"],
  [["british", "brits"], "uk"],
  [["californian", "californians"], "california"],
  [["canadian", "canadians"], "canada"],
  [["chicagoan", "chicagoans"], "chicago"],
  [["chilean", "chileans"], "chile"],
  [["chinese", "mandarin"], "china"],
  [["colombian", "colombians"], "colombia"],
  [["czech", "czechs"], "czech republic"],
  [["danish"], "denmark"],
  [["dutch"], "netherlands"],
  [["egyptian", "egyptians"], "egypt"],
  [["european", "europeans"], "europe"],
  [["filipino", "filipinos"], "philippines"],
  [["finnish"], "finland"],
  [["floridian", "floridians"], "florida"],
  [["french"], "france"],
  [["german", "germans"], "germany"],
  [["ghanaian", "ghanaians"], "ghana"],
  [["greek", "greeks"], "greece"],
  [["hungarian", "hungarians"], "hungary"],
  [["indian", "indians"], "india"],
  [["indonesian", "indonesians"], "indonesia"],
  [["irish"], "ireland"],
  [["israeli", "israelis"], "israel"],
  [["italian", "italians"], "italy"],
  [["japanese"], "japan"],
  [["kenyan", "kenyans"], "kenya"],
  [["kiwi", "kiwis"], "new zealand"],
  [["korean", "koreans"], "korea"],
  [["londoner", "londoners"], "london"],
  [["malaysian", "malaysians"], "malaysia"],
  [["mexican", "mexicans"], "mexico"],
  [["moroccan", "moroccans"], "morocco"],
  [["nigerian", "nigerians"], "nigeria"],
  [["nordic", "scandinavian", "scandinavians"], "scandinavia"],
  [["norwegian", "norwegians"], "norway"],
  [["pakistani", "pakistanis"], "pakistan"],
  [["parisian", "parisians"], "paris"],
  [["peruvian", "peruvians"], "peru"],
  [["portuguese"], "portugal"],
  [["romanian", "romanians"], "romania"],
  [["russian", "russians"], "russia"],
  [["scottish"], "scotland"],
  [["south african", "south africans"], "south africa"],
  [["spanish"], "spain"],
  [["swedish", "swedes"], "sweden"],
  [["swiss"], "switzerland"],
  [["taiwanese"], "taiwan"],
  [["texan", "texans"], "texas"],
  [["thai"], "thailand"],
  [["turkish"], "turkey"],
  [["ukrainian", "ukrainians"], "ukraine"],
  [["vietnamese"], "vietnam"],
  [["welsh"], "wales"],
];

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
  "answer", "answers", "apply", "applies", "applying", "ask", "asking", "chat", "chatting", "discuss", "feedback", "get",
  "got",
  "learn", "look", "looks", "name", "question", "questions", "reach", "remember", "see", "seeking",
  "speak", "speaks", "talked", "tell", "think", "trying", "understand", "understands",
  "hello", "hey", "mentioned", "okay", "thoughts",
  // Someone good at it, or fond of it.
  "able", "decent", "enjoy", "enjoys", "good", "great", "interested", "knowledgeable", "like", "likes",
  "guru", "oversees", "passionate", "reliable", "trustworthy", "whiz",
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

/**
 * The requests that say nothing of who is meant: "who should I talk to this week". Each is written
 * out whole. Nearly any word of asking or of a time is also a company, a trade or a tag ("an intro
 * to Next", "someone to speak"), so what is not written here names something.
 */
const SOMEBODY = "(?:who|anyone|anybody|someone|somebody|people)";
const THERE = "(?:(?:is|are) there )?";
const IS = "(?:(?:would|might|could) be |is |are )?";
const GOOD = "(?:most )?(?:good|great|best|right|important|interesting|useful|helpful|relevant) ";
const WHEN =
  "(?: (?:right now|now|today|tonight|tomorrow|soon|next|first|(?:this|next) (?:week|weekend|month|morning|afternoon|evening|year)))?";
const MEAL = "(?:coffee|lunch|dinner|breakfast|drinks?|chat|call)";
/** Ways of being in touch that take somebody after them, which says whose act it is: one speaks *to* them. */
const TALK_TO =
  "(?:(?:talk|speak)(?:ing)? (?:to|with)|reach(?:ing)? out to|(?:(?:get|getting|be) )?(?:back )?in touch with" +
  `|(?:catch|follow)(?:ing)? up with|check(?:ing)? in (?:with|on)|reconnect(?:ing)? with|(?:have|having|get|grab) (?:an? )?${MEAL} with)`;
const REACH =
  `(?:(?:${TALK_TO}|ask)(?: for (?:advice|help))?(?: (?:about|with) (?:this|that))?|call|contact|focus on|invite|know|meet(?:ing)?(?: with)?` +
  `|message|ping|prioritize|see|take (?:out )?(?:for|to) (?:an? )?${MEAL})`;
/** Everybody who can be found is in the network, so that says nothing. */
const WHO = "who (?:else )?(?:in my network )?";
export const ASKS_FOR_ANYONE = new RegExp(`^(?:${[
  `${WHO}(?:(?:should|can|could) (?:i|we) (?:else )?(?:be )?|do (?:i|we) need to )${REACH}${WHEN}`,
  `${THERE}${SOMEBODY} (?:else )?(?:i|we) (?:should|can|could) ${REACH}${WHEN}`,
  `(?:${THERE}(?:${SOMEBODY}|the) ${IS}(?:the )?(?:${GOOD})?|${GOOD}(?=pe))(?:person |people )?to ${TALK_TO}(?: about (?:this|that))?${WHEN}`,
  `${THERE}${SOMEBODY} ${IS}worth (?:${TALK_TO}|meeting|(?:an? )?${MEAL})${WHEN}`,
  `any (?:${GOOD})?(?:connections|introductions|intros|recommendations|suggestions) for (?:me|people to meet)${WHEN}`,
  `(?:${THERE}${SOMEBODY} )?${WHO}(?:can|could) help (?:me|us)(?: (?:with (?:this|that|(?:my|our) goals?)|reach (?:my|our) goals?)${WHEN})?`,
  `who (?:do|would) you (?:recommend|suggest|think) (?:i|we) (?:should )?${REACH}${WHEN}`,
].join("|")})$`);

const IS_OR_HAS = "(?:is|are|was|were|be|been|being|has|have|had|got|gets?|getting|owns?)";
const LATELY = "(?:already|also|currently|ever|just|may|might|never|now|recently|still)";
const SOME = "(?:an?|the|any|some|one|two|three|several|many|new|old|their own)";
/**
 * What somebody is or has themselves: "who's |", "does anybody have two |", "who has kids and a |".
 * In this and the next a bar stands for the need, with a space at each end of the whole.
 */
export const THEIR_OWN = new RegExp(
  ` (?:(?:is|are|was|were) ${SOMEBODY}|${SOMEBODY}(?: (?:else|here|in my network|that|${LATELY}))* ${IS_OR_HAS})` +
  `(?: (?:${IS_OR_HAS}|${LATELY}|${SOME}))*(?: \\S+ (?:and|or)(?: ${SOME})?)? \\|`
);
/** What they only know about or have for others: "who has | experience", as of tax, and "who has | for startups". */
export const KNOWN_ABOUT = new RegExp(`(?:has|have|had|got)(?: ${SOME})* \\| (?:for|to) |\\|(?: (?:and|or)(?: \\S+){1,2})? (?:${[
  "advice", "background", "company", "companies", "degree", "department", "experience", "expert", "experts", "expertise",
  "firms?", "industry", "jobs?", "knowledge", "people", "person", "position", "professionals?", "recommendations",
  "related", "roles?", "sector", "skills?", "suggestions", "team",
].join("|")}) `);

/** Words that say nothing in a goal of who could help with it: what the user is going to do, and when. */
export const SAYS_NOT_WHO: ReadonlySet<string> = new Set([
  "approach", "ask", "asking", "back", "call", "catch", "chat", "chatting", "discuss", "email", "focus", "follow", "get",
  "grab", "helpful", "helping", "invite", "message", "networking", "phone", "ping", "prioritize", "project", "projects",
  "question", "questions", "reach", "reaching", "reconnect", "see", "speak", "speaking", "talking", "text", "touch", "write",
  "breakfast", "coffee", "dinner", "drink", "drinks", "lunch",
  "able", "available", "free", "good", "great", "interesting", "new", "relevant", "right", "top", "useful", "valuable",
  "worth", "worthwhile",
  "afternoon", "currently", "day", "days", "evening", "first", "later", "moment", "month", "morning", "next", "now",
  "soon", "time", "today", "tomorrow", "tonight", "week", "weekend", "year",
  "about", "actually", "also", "another", "any", "anything", "else", "ever", "just", "maybe", "might", "more", "most",
  "much", "must", "other", "others", "out", "really", "some", "something", "still", "such", "then", "there", "thing",
  "things", "up",
  "goal", "goals", "plans", "priorities",
]);

/** General words that start no name even right after "at" or "left": "at another firm", "left recently". */
export const STARTS_NO_NAME: ReadonlySet<string> = new Set([
  "a", "after", "all", "already", "an", "another", "any", "before", "both", "each", "either", "elsewhere", "every", "few",
  "here", "lately", "many", "more", "most", "much", "now", "other", "others", "recently", "several", "some", "such", "that",
  "the", "there", "this", "today",
]);

export const DETERMINERS: ReadonlySet<string> = new Set(["a", "an", "any", "every", "some", "that", "the", "this"]);
export const PRONOUNS: ReadonlySet<string> = new Set(["he", "i", "it", "she", "that", "they", "this", "we", "which", "who", "you"]);
export const WHERE: ReadonlySet<string> = new Set(["around", "at", "by", "here", "in", "near", "nearby", "there"]);

const TIMES: ReadonlySet<string> = new Set([
  "afternoon", "day", "days", "evening", "month", "months", "morning", "quarter", "time", "week", "weekend", "weeks",
]);
/** What people look for company in. Their partner in it is no partner of a firm. */
const PASTIMES: ReadonlySet<string> = new Set([
  "badminton", "basketball", "bouldering", "chess", "climbing", "cycling", "dance", "dancing", "drinking", "fishing",
  "football", "golf", "gym", "hiking", "jogging", "padel", "pickleball", "poker", "running", "sailing", "skiing", "soccer",
  "sparring", "squash", "study", "surfing", "swimming", "tennis", "training", "travel", "volleyball", "workout", "yoga",
]);

/** What a thing starts with: whatever is done to it, the thing says who does that. */
const BEFORE_THING = [...DETERMINERS, "me", "my", "our", "us"];

/** Each word of the first lists, with all the words of the second beside it. */
function byWord(rows: ReadonlyArray<readonly [words: Iterable<string>, beside: Iterable<string>]>): ReadonlyMap<string, ReadonlySet<string>> {
  const all = new Map<string, Set<string>>();
  for (const [words, beside] of rows) for (const word of words) all.set(word, new Set([...(all.get(word) ?? []), ...beside]));
  return all;
}

/** General words only right after one of these: "the guy who", "who will be", "in charge". */
export const FILLER_AFTER = byWord([
  [["gal", "girl", "guy", "lady", "man", "woman"], DETERMINERS],
  [["may", "will"], PRONOUNS],
  [TIMES, ["coming", "last", "next", "spare", "these", "this"]],
  [["buddies", "buddy", "mate", "partner", "partners"], PASTIMES],
  [["bug", "call", "email", "message", "ping", "text"], ["i", "should", "we"]],
  [["call"], ["to"]],
  [["brain", "brains"], ["their", "whose"]],
  [["charge", "touch"], ["in"]],
  [["closest"], ["my", "the"]],
  [["direction"], ["right"]],
  [["living"], ["a"]],
  [["one", "side"], ["the"]],
  [["pick"], ["i", "to"]],
]);

/**
 * The same, right before one of these: "lives in", and not "live music". "Build me a pergola" asks
 * for a pergola, and "a hand with" for no surgeon.
 */
export const FILLER_BEFORE = byWord([
  [[
    "bring", "build", "building", "buy", "buying", "check", "do", "fix", "fixing", "give", "handle", "keep", "launch",
    "launching", "make", "making", "move", "open", "opening", "put", "review", "run", "sell", "selling", "set", "start",
    "starting", "take",
  ], BEFORE_THING],
  [["guide", "point", "teach", "told", "walk"], ["me", "us"]],
  [["coming", "last", "next", "spare"], TIMES],
  [["last"], ["meet", "met", "saw", "see", "speak", "spoke", "talk", "talked"]],
  [["live", "living"], WHERE],
  [["focus", "focused", "focuses", "focusing", "keen", "stuck", "tips"], ["on"]],
  [["deals", "familiar", "hand", "obsessed", "struggling", "stuck"], ["with"]],
  [["bug", "call", "cares", "crazy", "curious", "email", "ideas", "message", "ping", "talk", "text", "thinking"], ["about"]],
  [["call", "fit", "ideas", "perfect", "tips"], ["for"]],
  [["call"], ["if", "when"]],
  [["brain", "couple", "fan"], ["of"]],
  [["take", "takes", "taking"], ["care"]],
  [["brought", "catch"], ["up"]],
  [["go", "turn"], ["to"]],
  [["out"], ["there", "to"]],
  [["leads"], ["in", "on"]],
  [["getting"], ["into"]],
  [["said"], ["anything", "something", "that"]],
  [["forgot", "ideas"], ["what", "which", "who"]],
  [["quick"], ["question"]],
  [["pro"], ["at"]],
]);

/**
 * What is the user's own says nothing of whoever is asked for: "a piano teacher for my daughter".
 * Not who they know somebody as, which a note may say: "my old boss".
 */
export const OWN: ReadonlySet<string> = new Set([
  "aunt", "boyfriend", "brother", "business", "child", "children", "cousin", "dad", "daughter", "daughters", "family",
  "father", "fiance", "fiancee", "friend", "friends", "girlfriend", "grandfather", "grandmother", "husband", "kid", "kids",
  "mom", "mother", "mum", "nephew", "niece", "parents", "sister", "son", "sons", "spouse", "startup", "uncle", "wife",
]);
/** What may stand between: "my little brother", "our small business". */
export const OWN_KIND: ReadonlySet<string> = new Set([
  "best", "big", "elder", "eldest", "first", "little", "new", "old", "older", "own", "small", "young", "younger", "youngest",
]);
/** What users say they are doing themselves: "I just moved to Raleigh". */
export const ASKER_DOES: ReadonlySet<string> = new Set([
  "applied", "building", "launching", "learning", "moved", "moving", "opening", "relocated", "relocating", "started",
  "starting", "travelling", "traveling", "visiting",
]);
/** What may stand between "I" and that. */
export const ASKER_JUST: ReadonlySet<string> = new Set([
  "also", "am", "are", "currently", "finally", "have", "just", "now", "recently",
]);
/** How the user knows somebody, as a note has it: "people I used to work with" are colleagues. */
export const KNOWN_AS: ReadonlyArray<readonly [asked: RegExp, noted: string]> = [
  // Not "who can I work with", which is about work to come.
  [/(?<!(?:can|could|may|might|should|would|will) )(?:i|we)(?:['’‘]ve| have)?(?: (?:once|previously|recently|used? to))? work(?:ed|ing)? with/, "colleague"],
  [/from (?:my|our) (?:first|last|old|previous) (?:company|job|team|work|workplace)/, "colleague"],
  [/(?:i|we)(?: used? to)? (?:go|went) to (?:college|(?:high |grad |law |med )?school|uni|university) with/, "classmate"],
  [/(?:i|we)(?:['’‘]ve| have)? studied with/, "classmate"],
  [/(?:i|we)(?: used? to)? lived? with/, "roommate"],
];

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
  "compose", "curate", "dance", "donate", "drive", "manage", "massage", "raise", "restore", "skate", "write",
]);
/**
 * Words one letter off one of ours that are words themselves, and no slip: "printing" is not
 * painting. So are the names after them.
 */
export const SPELLED_RIGHT: ReadonlySet<string> = new Set([
  "banner", "battery", "beekeeper", "bitter", "booking", "border", "bottle", "breath", "broken", "bullet", "butter",
  "calling", "cancel", "cartoon", "castle", "chance", "change", "channel", "charge", "charity", "clarity", "clearer",
  "clearing", "coming", "consent", "contact", "content", "contest", "context", "contrast", "cooking", "corner",
  "counter", "country", "custom", "defense", "deliver", "denial", "differ", "directory", "diverse", "drilling",
  "driven", "finish", "former", "garbage", "genetic", "heading", "hearing", "hiding", "hiring", "hitting", "horse",
  "hungry", "hurting", "instead", "inventor", "latter", "leading", "letter", "literally", "looked", "making", "marine",
  "marker", "matter", "meditation", "message", "missing", "mixing", "normal", "office", "offline", "operation",
  "outdoor", "patient", "placed", "placing", "planet", "played", "player", "playing", "pointer", "polite", "poster",
  "printing", "processor", "produce", "properly", "protect", "removal", "resource", "retain", "rolling", "rotate",
  "rubber", "scroll", "seeing", "sensor", "setting", "settle", "shopping", "signing", "smiling", "sooner", "source",
  "stated", "street", "strike", "suffer", "supplier", "tracing", "tracking", "trailer", "trapped", "visually",
  "winner", "worried", "written",
  "alexandra", "antonia", "austen", "barker", "barrett", "bauman", "boeing", "brooke", "burgess", "caroline", "carson",
  "carter", "carver", "dalton", "deliveroo", "francis", "freeman", "gardner", "goodman", "landon", "lockheed", "marion",
  "pearson", "porter", "sidney", "stanford", "taylor", "tucker", "wright",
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
