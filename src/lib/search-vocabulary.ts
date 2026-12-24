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
  ["web developer", "web development", "web designer", "webmaster"],
  ["mobile developer", "app developer", "ios developer", "android developer"],
  ["data engineer", "data engineering"],
  ["user research", "user researcher", "ux research", "ux researcher"],
  ["computer vision", "image recognition"],
  ["speech recognition", "voice recognition"],
  ["chatbot", "chatbots", "conversational ai"],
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
  ["dj", "disc jockey", "deejay"],
  ["railway", "railroad", "rail"],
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
  ["blogger", "blog", "blogs", "blogging"],
  ["screenwriter", "scriptwriter", "screenwriting"],
  ["social media manager", "community manager", "social media"],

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
  ["data protection", "privacy"],
  ["gym", "fitness", "health club", "fitness center", "fitness centre", "fitness studio"],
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
  ["travel", "travels", "traveling", "travelling", "traveler", "traveller"],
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
  veteran: ["military", "army", "navy", "marines"],
  writer: ["author", "novelist", "copywriter", "blogger", "screenwriter"],
  author: ["writer", "novelist"],
  "wedding planner": ["event planner"],
  "yoga teacher": ["yoga instructor"],
  beer: ["homebrewing", "homebrewer", "homebrew"],
  brewing: ["homebrewing", "homebrewer", "homebrew"],
  "electricity bill": ["utilities", "energy", "power"],
  "energy bill": ["utilities", "electricity", "power"],
  "gas bill": ["utilities", "energy", "oil and gas"],
  er: ["emergency room", "emergency medicine", "emergency department", "emergency physician"],
  freight: ["haulage", "trucking", "shipping", "logistics"],
  trucking: ["freight"],
  shipping: ["freight", "maritime", "logistics"],
  hire: ["recruiter", "recruiting", "headhunter"],
  lending: ["credit", "mortgage"],
  piano: ["pianist"],
  relative: ["cousin", "uncle", "aunt", "nephew", "niece"],
  shrink: ["therapist", "psychologist", "psychiatrist", "psychotherapist", "counselor"],
  // Whoever has the say, whatever the title is called there.
  leadership: ["head", "director", "vp", "chief", "ceo", "founder"],
  // A kind of company, and the ones everybody knows.
  airline: ["aviation", "airlines", "airways", "lufthansa"],
  faang: ["facebook", "meta", "apple", "amazon", "netflix", "google"],
  payments: ["payment processing", "stripe", "paypal", "adyen"],
  streaming: ["netflix", "hulu", "spotify", "twitch", "roku"],
  "grocery store": ["supermarket", "grocery", "whole foods", "walmart", "kroger", "tesco"],
  "hotel chain": ["hotels", "hospitality", "marriott", "hilton", "hyatt", "accor"],
  "hotel group": ["hotels", "hospitality", "marriott", "hilton", "hyatt", "accor"],
  supermarket: ["grocery", "whole foods", "walmart", "kroger", "tesco"],
  vegetarian: ["vegan", "plant based"],
  // A kind of school, and the ones everybody knows.
  "art school": ["risd", "parsons", "pratt institute", "calarts", "school of visual arts", "rhode island school of design"],
  "business school": ["mba", "wharton", "insead", "harvard business school", "london business school", "kellogg"],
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
 */
export const NEEDS: ReadonlyArray<readonly [asked: readonly string[], who: readonly string[]]> = [
  // The home
  [["bookcase", "bookshelf", "bookshelves", "cabinet", "cupboard", "furniture", "shelves", "shelving", "staircase",
    "wardrobe", "woodwork"],
    ["carpenter", "joiner", "joinery", "cabinetmaker", "woodworker"]],
  [["burst pipe", "flooded", "water damage"], ["plumber", "plumbing", "restoration", "general contractor"]],
  [["bathroom", "drain", "faucet", "leak", "pipe", "sink", "tap", "toilet"], ["plumber", "plumbing"]],
  [["boiler", "radiator"], ["plumber", "plumbing", "heating engineer", "hvac"]],
  [["fuse box", "light switch", "rewiring", "socket", "wiring"], ["electrician", "electrical contractor"]],
  [["gutter", "roof"], ["roofer", "roofing"]],
  [["paint my", "repaint", "wallpaper"], ["painter", "decorator"]],
  [["decorate my", "home decor", "redecorate"], ["interior designer", "interior design", "interior decorator", "decorator"]],
  [["blueprint", "design a building", "design a house", "design building", "design house", "design my house",
    "floor plan"],
    ["architect", "architecture", "architectural"]],
  [["build bridge", "build road", "build tunnel"], ["civil engineer", "structural engineer", "civil engineering"]],
  [["garden", "hedge", "lawn", "yard"], ["gardener", "landscaper", "landscaping"]],
  [["attic", "basement", "extension", "loft", "remodel", "remodeling", "renovate", "renovation"],
    ["builder", "construction", "general contractor", "architect", "carpenter"]],
  [["key cut", "lock", "locked out"], ["locksmith"]],
  [["assemble my", "fix thing", "flat pack", "hang a picture", "hang picture", "odd job", "put up shelves"],
    ["handyman", "handywoman", "home repair", "carpenter"]],
  [["clean my", "maid"], ["cleaner", "cleaning", "housekeeper", "janitor"]],
  [["cattle", "cow", "crop", "grow vegetable", "livestock", "raise chicken"],
    ["farmer", "farming", "rancher", "agriculture"]],
  [["bees", "honey"], ["beekeeper", "beekeeping", "apiary"]],
  [["bed bug", "mice", "rats", "termites", "wasps"], ["pest control", "exterminator"]],
  [["cracked screen", "fix phone", "phone screen"], ["phone repair", "electronics repair", "repair technician"]],
  [["burglar alarm", "cctv", "security camera"], ["security systems", "alarm technician", "locksmith"]],
  [["garbage", "rubbish", "sewage", "trash"], ["waste management", "sanitation", "recycling"]],
  [["dishwasher", "dryer", "fridge", "oven", "washing machine"], ["appliance repair", "handyman"]],
  [["move house", "moving company", "removals"], ["mover", "moving company", "removals", "relocation"]],
  [["apartment", "buy a home", "buy a house", "first home", "flat", "house hunting", "landlord", "rent a place",
    "sell my home", "sell my house"],
    ["realtor", "real estate", "estate agent", "letting agent", "property manager"]],
  [["house price", "housing", "property price", "rent price"],
    ["real estate", "realtor", "estate agent", "property manager"]],

  [["home value", "value my home", "value my house"], ["appraiser", "surveyor", "realtor", "real estate"]],

  // Cars and getting about
  [["race car", "racing car"], ["racing driver", "race car driver", "motorsport", "racing"]],
  [["cab", "taxi"], ["taxi driver", "cab driver", "chauffeur", "uber driver"]],
  [["brakes", "car", "gearbox", "oil change", "tire", "tyre"],
    ["mechanic", "auto repair", "car repair", "garage", "automotive"]],
  [["aeroplane", "aircraft", "airplane", "fly a plane", "fly plane", "helicopter", "private jet"],
    ["pilot", "aviator", "aviation"]],
  [["cruise ship"], ["ship captain", "cruise", "maritime", "sailor"]],
  [["second hand car", "sell used car", "used car"], ["car dealer", "car salesman", "car dealership", "auto sales"]],
  [["package", "parcel"], ["courier", "delivery driver", "logistics", "shipping"]],
  [["holiday", "trip", "vacation"], ["travel agent", "travel agency", "travel advisor", "tour operator"]],

  // Money
  [["tax", "taxes", "tax return"], ["accountant", "tax advisor", "tax adviser", "cpa", "bookkeeper", "accounting"]],
  [["keep my book", "keep our book", "keep the book", "do my book", "do our book", "do the book", "invoice", "payroll"],
    ["bookkeeper", "accountant", "accounting"]],
  [["pension", "retirement", "savings"],
    ["financial advisor", "financial adviser", "financial planner", "wealth manager", "wealth management"]],
  [["mortgage"], ["mortgage broker", "loan officer", "lending"]],
  [["bankruptcy", "credit score", "debt"], ["credit counselor", "financial advisor", "bankruptcy lawyer", "restructuring"]],
  [["acquisition", "ipo", "merger"],
    ["investment banker", "mergers", "investment banking", "corporate development", "corporate lawyer"]],
  [["wall street"], ["investment banker", "trader", "investment banking", "hedge fund", "goldman sachs", "morgan stanley"]],
  [["funding", "fundraise", "fund my startup", "pitch deck", "raise a round", "raise capital", "raise funding",
    "raise money", "seed funding", "seed money", "seed round", "term sheet"],
    ["investor", "venture capital", "vc", "venture capitalist", "angel investor"]],
  [["insurance"], ["insurer", "underwriter", "actuary"]],
  [["inflation", "interest rate", "recession"], ["economist", "economics", "macro"]],
  [["fraud", "money laundering", "scam"], ["risk analyst", "anti money laundering", "aml", "compliance", "risk"]],
  [["export", "import", "tariff"], ["international trade", "customs", "logistics", "supply chain"]],
  [["share price", "stock market", "stock tip", "stocks", "stocks and shares"],
    ["trader", "stockbroker", "equity research", "portfolio manager"]],

  // The law
  [["contract", "evicted", "eviction", "lawsuit", "sue", "sued", "suing"],
    ["lawyer", "attorney", "solicitor", "litigation", "litigator"]],
  [["alimony", "child custody", "custody battle", "divorce", "prenup"],
    ["family lawyer", "family law", "divorce lawyer", "lawyer", "attorney", "solicitor"]],
  [["arrested", "bail", "court date", "parking ticket", "speeding ticket", "traffic ticket"],
    ["lawyer", "attorney", "solicitor", "criminal defense", "public defender", "barrister"]],
  [["draw up a will", "inheritance", "make a will", "my will", "probate", "wills and trusts", "write a will"],
    ["estate planning", "lawyer", "attorney", "solicitor"]],
  [["copyright", "patent", "trademark"], ["intellectual property", "ip", "lawyer", "attorney"]],
  [["citizenship", "green card", "immigration", "passport", "visa", "work permit"],
    ["immigration lawyer", "immigration attorney", "immigration"]],

  [["fired", "unfair dismissal", "workers rights", "wrongful termination"],
    ["employment lawyer", "employment attorney", "employment law", "labor lawyer", "union"]],
  [["gdpr", "privacy policy"], ["data protection", "privacy lawyer", "privacy counsel", "privacy", "compliance"]],
  [["jury", "testify"], ["lawyer", "attorney", "judge", "litigator", "prosecutor"]],
  [["notarise", "notarize"], ["notary", "notary public"]],
  [["election", "run for office", "running for office"],
    ["politician", "campaign manager", "political", "councillor", "candidate"]],
  [["consulate", "embassy", "foreign policy"], ["diplomat", "foreign service", "ambassador", "consul"]],

  // Work
  [["bring in client", "bring in new client", "find client", "find new client", "win client"],
    ["business development", "account executive", "sales", "growth", "partnerships"]],
  [["look after client", "manage client"], ["account manager", "customer success", "client services", "account executive"]],
  [["complaint", "handle complaint"], ["customer service", "customer support", "customer success"]],
  [["on schedule", "on track"], ["project manager", "program manager", "scrum master", "operations"]],
  [["salary", "salary negotiation"], ["compensation", "human resources", "hr", "recruiter"]],
  [["cover letter", "find a job", "find me a job", "get a job", "job hunt", "job hunting", "job search", "my cv",
    "my resume"],
    ["recruiter", "recruiting", "talent acquisition", "headhunter", "career coach"]],
  [["own boss", "work for herself", "work for himself", "work for themselves", "work for yourself"],
    ["freelancer", "freelance", "self employed", "founder", "owner", "independent"]],
  [["remote work", "wfh", "work from home", "work remotely"], ["remote", "freelancer", "freelance", "telecommute"]],
  [["answer phone", "answer the phone", "front desk"],
    ["receptionist", "secretary", "call center", "administrative assistant"]],
  [["assembly line", "factory", "production line"],
    ["manufacturing", "plant manager", "production manager", "machinist", "assembler"]],
  [["do deal", "does deal"], ["business development", "partnerships", "mergers", "corporate development", "sales"]],
  [["do the hiring", "does the hiring"],
    ["recruiter", "talent acquisition", "recruiting", "human resources", "hiring manager"]],
  [["layoff", "parental leave", "pay rise"], ["human resources", "hr", "people operations", "compensation"]],
  [["own business", "own company", "start a business", "start a company", "their own business", "their own company"],
    ["founder", "cofounder", "co founder", "entrepreneur", "owner"]],

  // Health
  [["dog", "kitten", "pet", "puppy"], ["veterinarian", "vet", "veterinary", "animal hospital"]],
  // "Cat" alone is a name as well.
  [["cat doctor", "doctor for my cat", "doctor for my dog", "doctor for my pet", "dog doctor", "pet doctor"],
    ["veterinarian", "vet", "veterinary", "animal hospital"]],
  [["my cat", "our cat", "sick cat"], ["veterinarian", "vet", "veterinary", "animal hospital", "cat", "cats"]],
  [["brace", "teeth", "tooth", "toothache"], ["dentist", "dental", "orthodontist"]],
  [["eyesight", "glasses"], ["optometrist", "optician", "ophthalmologist"]],
  [["back pain", "bad back", "bad knee", "my back", "my knee", "my neck", "my shoulder", "sore back", "sore knee",
    "sports injury"],
    ["physical therapist", "physiotherapist", "physio", "chiropractor", "osteopath"]],
  [["blood pressure", "heart", "heart attack", "heart surgery"], ["cardiologist", "cardiology", "cardiac"]],
  [["blood test"], ["phlebotomist", "lab technician", "nurse", "pathologist"]],
  [["earache", "hearing loss", "my ear", "sinus", "tinnitus"], ["audiologist", "ent", "otolaryngologist"]],
  [["acne", "eczema", "mole", "rash", "skin"], ["dermatologist", "dermatology"]],
  [["cancer"], ["oncologist", "oncology"]],
  [["brain"], ["neurologist", "neuroscientist", "neurosurgeon", "neurology", "neuroscience"]],
  [["addiction", "rehab", "sober"], ["addiction counselor", "substance abuse", "therapist", "counselor", "social worker"]],
  [["cpr", "first aid"], ["paramedic", "emt", "emergency medical", "emergency medicine"]],
  [["asthma", "lung"], ["pulmonologist", "pulmonary", "respiratory therapist"]],
  [["broken bone", "fracture", "hip replacement", "knee surgery"],
    ["orthopedic surgeon", "orthopedic", "orthopaedic", "physical therapist", "physiotherapist"]],
  [["diabetes", "hormone", "thyroid"], ["endocrinologist", "endocrinology", "dietitian"]],
  [["digestion", "gut", "stomach"], ["gastroenterologist", "gastroenterology", "nutritionist", "dietitian"]],
  [["fertility", "ivf"], ["embryologist", "reproductive", "obstetrician", "ob gyn", "gynecologist"]],
  [["kidney"], ["nephrologist", "nephrology", "urologist"]],
  [["ct scan", "mri", "x ray"], ["radiologist", "radiology", "radiographer"]],
  [["botox", "facelift", "nose job", "plastic surgery"], ["plastic surgeon", "cosmetic surgeon", "aesthetics"]],
  [["meditation", "mindfulness"], ["meditation teacher", "yoga instructor", "yoga teacher", "mindfulness coach"]],
  [["allergies", "allergy"], ["allergist", "immunologist", "immunology"]],
  [["birth", "deliver baby", "have a baby", "pregnancy", "pregnant"], ["midwife", "obstetrician", "doula", "ob gyn"]],
  [["alzheimers", "concussion", "dementia", "epilepsy", "migraine", "parkinsons", "stroke patient"],
    ["neurologist", "neurology", "geriatric", "occupational therapist"]],
  [["adhd", "autism", "autistic", "dyslexia", "special needs"],
    ["special education", "behavior analyst", "speech therapist", "occupational therapist", "child psychologist"]],
  [["deaf", "hard of hearing", "hearing aid"], ["audiologist", "sign language", "asl", "interpreter"]],
  [["medication", "prescription"], ["pharmacist", "pharmacy"]],
  [["anxiety", "burnout", "depression", "grief", "panic attack", "stress", "trauma"],
    ["therapist", "psychologist", "psychiatrist", "counselor", "counsellor"]],
  [["diet", "eat better", "eating", "lose weight", "weight loss"], ["nutritionist", "dietitian", "dietician", "nutrition"]],
  [["clinical trial", "drug approval", "fda approval"],
    ["clinical research", "regulatory affairs", "pharmaceutical", "biotech"]],
  [["design medicine", "develop drug", "drug development", "make medicine", "new drug"],
    ["drug discovery", "pharmaceutical", "medicinal chemist", "biotech", "pharmacologist", "biochemist"]],
  [["vaccine", "virus"], ["immunologist", "epidemiologist", "virologist", "immunology", "epidemiology"]],
  [["elder care", "elderly", "elderly parent", "old folk", "old people", "senior citizen"],
    ["caregiver", "carer", "home care", "nursing home", "geriatric", "senior living"]],
  [["get fit", "get in shape", "workout"], ["personal trainer", "fitness trainer", "fitness coach", "gym", "fitness"]],

  // Children and studying
  [["exam prep", "homework", "math help", "sat prep"], ["tutor", "teacher", "tutoring"]],
  [["algebra", "calculus", "geometry", "trigonometry"],
    ["math teacher", "math tutor", "maths teacher", "mathematics", "tutor", "math"]],
  [["in college", "in school", "in university", "undergrad"], ["student", "undergraduate", "college student", "intern"]],
  [["look after my kid", "mind my kid", "watch my kid"], ["nanny", "babysitter", "childcare", "daycare"]],
  [["college admission", "college application", "university application"],
    ["admissions", "admissions officer", "college counselor"]],
  [["dissertation", "thesis"], ["professor", "phd", "academic", "lecturer"]],

  // Food and parties
  [["cut meat", "meat"], ["butcher", "charcuterie"]],
  [["birthday cake", "cake", "wedding cake"], ["baker", "bakery", "pastry chef", "patisserie", "cake decorator"]],
  [["buffet", "catering", "dinner party"], ["caterer", "chef"]],
  [["recipe"], ["chef", "cook", "baker"]],
  [["cocktail"], ["bartender", "mixologist"]],
  [["wine"], ["winemaker", "sommelier", "vintner", "vineyard"]],
  [["birthday party", "gala", "throw a party", "wedding"],
    ["wedding planner", "event planner", "event manager", "event coordinator", "caterer"]],
  [["marry us", "officiate"], ["officiant", "celebrant", "minister", "priest", "pastor"]],
  [["give talk", "give a talk", "guest speaker"], ["speaker", "keynote", "lecturer"]],
  [["blind date", "matchmaking"], ["matchmaker", "dating coach"]],
  [["conference", "event"], ["event planner", "event manager", "event coordinator", "event producer"]],
  [["bouquet", "flower"], ["florist", "flower shop", "floristry"]],
  [["engagement ring", "wedding ring"], ["jeweler", "jeweller", "jewelry", "jewellery", "goldsmith"]],

  // How one looks
  [["alteration", "dress", "gown", "tuxedo", "wedding dress"], ["tailor", "seamstress", "dressmaker", "fashion designer"]],
  [["cut hair", "haircut", "my hair"], ["hairdresser", "hairstylist", "hair stylist", "barber", "hair salon"]],

  [["fragrance", "perfume"], ["perfumer", "fragrance"]],
  [["facial", "skincare"], ["esthetician", "aesthetician", "beautician", "dermatologist", "cosmetics"]],

  // Computers
  [["homepage", "make a website", "web design", "website", "web site"],
    ["web developer", "web designer", "web development", "webmaster", "frontend"]],
  [["app", "build an app", "build app", "make an app", "make app", "mobile app", "my app", "our app"],
    ["app developer", "mobile developer", "ios", "android", "software engineer"]],
  [["laptop", "my computer", "printer", "wifi"], ["it support", "technical support", "help desk", "computer repair"]],
  [["data breach", "hacked", "hacker", "hacking", "phishing"],
    ["cybersecurity", "information security", "security engineer", "penetration tester"]],
  [["downtime", "keep crashing", "keep going down", "outage", "site down", "site is down", "uptime"],
    ["site reliability", "sre", "devops", "system administrator"]],
  [["spreadsheet"], ["analyst", "accountant"]],
  [["dashboard"], ["data analyst", "business intelligence", "analytics", "bi analyst"]],
  [["language model", "neural net", "neural network", "train a model", "train model"],
    ["machine learning", "deep learning", "ml engineer", "data scientist", "artificial intelligence", "nlp"]],
  [["fix server", "our server", "server room"], ["system administrator", "it support", "devops", "sre", "infrastructure"]],
  [["google ranking", "search ranking", "website traffic"],
    ["seo", "search engine optimization", "content marketing", "growth"]],
  [["usability", "user interview"], ["user researcher", "ux researcher", "user research", "ux", "product designer"]],
  [["computer chip", "microchip"], ["semiconductor", "semiconductors", "chip design", "hardware engineer"]],
  [["software testing", "test software"], ["qa", "quality assurance", "test engineer", "sdet", "tester"]],
  [["roadmap", "product roadmap"], ["product manager", "product owner", "head of product"]],
  [["online shop", "online store", "sell online"], ["ecommerce", "e commerce", "shopify", "online retail"]],
  [["churn", "user growth"], ["growth", "customer success", "product analytics"]],

  // Words, pictures and being heard of
  [["ad copy", "catchphrase", "slogan", "tagline"], ["copywriter", "copywriting"]],
  [["brochure", "business card", "flyer", "logo"],
    ["graphic designer", "graphic design", "brand designer", "visual designer", "illustrator"]],
  [["family photo", "headshot", "photo shoot", "photoshoot", "portrait", "take a photo", "take photo", "take picture",
    "wedding photo"],
    ["photographer", "photography"]],
  [["make a video", "promo video", "shoot a video", "video shoot"],
    ["videographer", "video producer", "video editor", "filmmaker"]],
  [["edit my book", "edit my essay", "proofread", "proofreading"], ["editor", "proofreader", "copyeditor", "copy editor"]],
  [["narrate", "voiceover"], ["voice actor", "narrator", "voice artist"]],
  [["brand awareness", "promote my", "word out"], ["marketing", "marketer", "advertising", "branding"]],
  [["magazine", "news story", "newspaper", "tabloid"], ["journalist", "reporter", "editor", "journalism"]],
  [["crisis management", "pr crisis"], ["public relations", "communications", "publicist", "crisis communications"]],
  [["cartoon", "comic strip"], ["cartoonist", "animator", "illustrator", "animation"]],
  [["sculpture", "statue"], ["sculptor", "potter", "ceramicist", "ceramics"]],
  [["art show", "exhibition"], ["curator", "gallerist", "gallery", "artist"]],
  [["record a song", "record an album", "recording studio", "sound mixing"],
    ["sound engineer", "audio engineer", "music producer", "record producer", "producer"]],
  [["press coverage", "press release", "publicity"], ["public relations", "pr", "publicist", "communications"]],
  [["publish a book", "publish my book", "publish my novel"], ["publisher", "literary agent", "editor", "author"]],
  [["screenplay"], ["screenwriter", "playwright", "scriptwriter"]],
  [["my speech"], ["speechwriter", "speech writer", "speaking coach"]],
  [["instrument", "musical instrument"], ["musician", "guitarist", "pianist", "violinist", "guitar", "piano"]],
  [["band", "gig"], ["musician", "guitarist", "drummer", "singer", "dj", "bassist"]],
  [["music"], ["musician", "singer", "guitarist", "pianist", "composer", "songwriter"]],

  // What somebody does, where the job is called something else
  [["acts"], ["actor", "actress", "acting", "theater", "theatre"]],
  [["draws"], ["illustrator", "artist", "drawing", "cartoonist", "animator"]],
  [["sell car"], ["car dealer", "car salesman", "car dealership", "auto sales"]],
  [["sell home", "sell house"], ["realtor", "real estate", "estate agent"]],
  [["sell art"], ["art dealer", "gallery", "gallerist"]],
  [["write code"], ["software engineer", "developer", "programmer"]],
  [["write song"], ["songwriter", "composer", "musician"]],
  [["write grant"], ["grant writer", "grants manager", "fundraiser"]],
  [["run ad"], ["advertising", "growth marketer", "performance marketing", "paid media", "media buyer"]],
  [["plan city"], ["urban planner", "city planner", "urban planning"]],
  [["plan party", "plan wedding"], ["event planner", "wedding planner", "event manager"]],
  [["catch criminal", "solve crime"], ["detective", "police", "investigator"]],
  [["fight fire", "put out fire"], ["firefighter", "fire department"]],
  [["raise money for charity"], ["fundraiser", "fundraising", "development director", "nonprofit"]],
  [["do magic", "magic trick"], ["magician", "illusionist"]],
  [["do comedy", "stand up", "tell joke"], ["comedian", "comic", "comedy", "improv"]],

  // Faith
  [["pray", "prayer"], ["pastor", "priest", "minister", "imam", "rabbi", "chaplain"]],
  [["church", "sermon"], ["pastor", "priest", "minister", "reverend", "vicar", "chaplain"]],
  [["mosque"], ["imam"]],
  [["synagogue"], ["rabbi", "cantor"]],

  // At home
  [["child", "children", "kid"], ["daughter", "daughters", "son", "sons", "twins", "toddler"]],
  [["baby", "newborn"], ["pregnant", "parental leave", "maternity leave", "paternity leave", "midwife", "newborn"]],
  [["married"], ["wife", "husband", "wedding", "honeymoon"]],

  // What people do for fun
  [["athletic", "sporty"], ["marathon", "triathlon", "tennis", "athlete", "soccer", "cycling"]],
  [["bookworm"], ["book club", "novels", "reading"]],
  [["camping", "outdoors", "outdoorsy"], ["hiking", "camping", "backpacking", "climbing", "kayaking"]],
  [["bicycle", "bike", "cycling"], ["cyclist", "cycling", "triathlon", "triathlete"]],
  [["bird", "birding", "birdwatching"], ["birder", "birdwatcher", "birdwatching", "ornithologist"]],
  [["boat", "sailing"], ["sailor", "sailing", "yacht", "skipper"]],
  [["bouldering", "climbing"], ["climber", "bouldering", "mountaineer", "mountaineering", "alpinist"]],
  [["choir"], ["choral", "chorister", "singer"]],
  [["dance", "dancing"], ["choreographer", "ballet", "ballerina"]],
  [["drawing", "painting", "sketching"], ["artist", "painter", "illustrator"]],
  [["fishing"], ["angler", "angling", "fisherman"]],
  [["hiking", "trekking"], ["trekking", "backpacking", "mountaineering", "rambler"]],
  [["martial art", "self defence", "self defense"], ["karate", "judo", "jiu jitsu", "taekwondo", "boxing", "kickboxing"]],
  [["jogging", "marathon", "running"], ["runner", "marathon", "marathons", "jogging", "triathlon"]],
  [["skiing", "snowboarding"], ["snowboarder", "snowboarding", "ski instructor"]],
  [["soccer"], ["footballer", "football"]],
  [["sport"], ["athlete", "olympian", "footballer", "coach"]],
  [["planets", "stargazing", "telescope"], ["astronomer", "astronomy", "astrophysicist"]],
  [["horse", "horse riding"], ["equestrian", "horseback", "jockey", "stables"]],

  // Whoever has the say, whatever the title is called there
  [["head of"], ["director", "lead", "vp", "vice president", "chief"]],
  [["big boss", "run a company", "run the company"],
    ["ceo", "founder", "owner", "president", "managing director", "chief executive"]],
  [["big shot", "bigwig", "higher up", "senior leader", "top brass"], ["director", "vp", "head", "chief", "ceo", "founder"]],
  [["director of", "vp of"], ["head", "lead", "vp", "vice president", "chief"]],

  // What people who do such work are called behind their backs
  [["bean counter"], ["accountant", "accounting", "bookkeeper", "cpa", "finance"]],
  [["number cruncher", "number person"], ["analyst", "statistician", "accountant", "finance", "actuary"]],
  [["money guy", "money person"], ["finance", "accountant", "cfo", "bookkeeper"]],
  [["computer person", "computer whiz", "it guy", "it person"],
    ["it support", "technical support", "system administrator", "help desk", "software engineer"]],

  // A kind of company, and the ones everybody knows
  [["ai company", "ai lab"], ["openai", "anthropic", "deepmind", "artificial intelligence"]],
  [["big 4", "big four"], ["deloitte", "pwc", "kpmg", "ernst young", "ey"]],
  [["big tech", "tech giant"], ["google", "amazon", "microsoft", "meta", "apple", "netflix"]],
  [["car company", "car maker"], ["automotive", "tesla", "toyota", "ford", "general motors", "volkswagen"]],
  [["crypto exchange"], ["coinbase", "kraken", "binance"]],
  [["fast food"], ["mcdonalds", "burger king", "taco bell", "kfc", "chipotle"]],
  [["food delivery"], ["doordash", "uber eats", "grubhub", "deliveroo", "instacart"]],
  [["investment bank"],
    ["investment banking", "investment banker", "goldman sachs", "morgan stanley", "jpmorgan", "barclays"]],
  [["management consulting", "strategy consulting"],
    ["mckinsey", "bain", "bcg", "boston consulting", "deloitte", "accenture"]],
  [["ride hailing", "ride sharing"], ["uber", "lyft"]],
  [["social media company", "social network"], ["facebook", "instagram", "linkedin", "tiktok", "snapchat"]],
  // The word itself is one of asking.
  [["recommendation algorithm", "recommendation engine", "recommendation system"],
    ["recommender", "recommendation systems", "personalization"]],

  // The world
  [["carbon footprint", "green energy"], ["sustainability", "climate", "renewable energy", "cleantech", "environmental"]],
  [["dinosaur", "earthquake", "fossil", "mineral", "rocks", "volcano"],
    ["geologist", "geology", "paleontologist", "seismologist"]],
  [["weather"], ["meteorologist", "meteorology"]],
  [["coral reef", "marine life", "ocean", "shark", "whale"],
    ["oceanographer", "marine biologist", "marine biology", "oceanography", "marine scientist"]],
  [["animal behavior", "animal behaviour", "endangered species", "wildlife"],
    ["zoologist", "wildlife biologist", "ecologist", "conservationist", "conservation", "zoology"]],
  [["butterfly", "insect"], ["entomologist", "entomology", "lepidopterist"]],
  [["houseplant", "orchid", "study plant", "wildflower"],
    ["botanist", "botany", "horticulturist", "horticulture", "gardener"]],
  [["mushroom"], ["mycologist", "mycology", "forager"]],
  [["ancient egypt", "ancient greece", "ancient history", "ancient rome", "artifact", "excavation", "old bones", "ruins"],
    ["archaeologist", "archaeology", "historian", "classicist", "classics", "egyptologist"]],
  [["medieval", "middle ages", "world war"], ["historian", "history", "medievalist"]],
  [["human behavior", "human behaviour", "study people"],
    ["psychologist", "anthropologist", "sociologist", "behavioral scientist", "behavioural scientist"]],
  [["map"], ["cartographer", "cartography", "gis", "mapping"]],
  [["burglary", "crime"], ["police", "detective", "criminologist"]],
  [["electricity", "energy"], ["utilities", "power", "oil and gas", "renewables", "solar"]],
];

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
  "helping", "helps", "hurting", "hurts", "introductions", "intros", "knew", "meeting", "meets", "met", "needed",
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
  "must", "new", "other", "others", "out", "really", "some", "something", "still", "such", "then", "there", "thing",
  "things",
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
  "compose", "curate", "dance", "donate", "drive", "manage", "massage", "restore", "skate", "write",
]);
/**
 * Words one letter off one of ours that are words themselves, and no slip: "printing" is not
 * painting. So are the names after them.
 */
export const SPELLED_RIGHT: ReadonlySet<string> = new Set([
  "banner", "battery", "bitter", "booking", "border", "bottle", "breath", "broken", "bullet", "butter", "calling",
  "cancel", "castle", "chance", "change", "channel", "charge", "charity", "clarity", "clearer", "clearing", "coming",
  "consent", "contact", "content", "contest", "context", "contrast", "cooking", "corner", "counter", "country",
  "custom", "defense", "deliver", "denial", "differ", "directory", "diverse", "drilling", "driven", "finish",
  "former", "garbage", "genetic", "heading", "hiding", "hitting", "horse", "hungry", "instead", "inventor", "latter",
  "leading", "letter", "literally", "looked", "making", "marine", "marker", "matter", "message", "missing", "mixing",
  "normal", "office", "offline", "operation", "outdoor", "placed", "placing", "planet", "played", "player", "playing",
  "pointer", "polite", "poster", "printing", "processor", "produce", "properly", "protect", "removal", "resource",
  "retain", "rolling", "rotate", "rubber", "scroll", "seeing", "sensor", "setting", "settle", "shopping", "signing",
  "smiling", "sooner", "source", "stated", "street", "strike", "suffer", "supplier", "tracing", "tracking", "trailer",
  "trapped", "visually", "winner", "worried", "written",
  "alexandra", "antonia", "austen", "barker", "barrett", "bauman", "brooke", "burgess", "caroline", "carson",
  "carter", "carver", "dalton", "francis", "freeman", "gardner", "goodman", "landon", "marion", "pearson", "porter",
  "sidney", "taylor", "tucker", "wright",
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
