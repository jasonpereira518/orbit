/**
 * Words of everyday English messages, which anybody writes to anybody. The copying check
 * (`@/lib/draft-examples`) takes a capitalised one for no name, and six of them in a row for no copy.
 *
 * ponytail: a list, not a language model. A word missing here costs a draft its examples; add it
 * when that shows up. Nothing that states a fact about somebody's life or work belongs: no family,
 * health, money, places, jobs, companies, products, projects or events. Nor he, she or they,
 * so that "we had to let her go" counts. As `plainWords` leaves them: lower case, apostrophes
 * closed up, so "ill" is here for "I’ll".
 */
export const EVERYDAY_WORDS: ReadonlySet<string> = new Set(
  `
  a an the this that these those some any no none all both each every either neither another other others such same own
  i me my mine myself we us our ours ourselves you your yours yourself yourselves it its itself one ones
  someone somebody something anyone anybody anything everyone everybody everything nobody nothing
  who whom whose what whatever which whichever when whenever where wherever why how however
  of in on at to for from with without within by into onto over under above below after before between among through
  throughout during until till since up down out off around about across along against toward towards near past per via
  like unlike plus than as
  and or but nor so yet if whether because cause although though while whilst unless once also too either else then
  be am is are was were been being have has had having do does did done doing will would shall should can cannot could
  may might must ought
  im ive ill id youre youve youll youd were weve well wed its itll thats thatll thered theres therell heres whats whos
  hows wheres lets isnt arent wasnt werent dont doesnt didnt havent hasnt hadnt wont wouldnt shant shouldnt cant couldnt
  mustnt mightnt neednt aint gonna wanna gotta lemme
  not never ever always often sometimes usually rarely again already still just only even really very quite rather pretty
  fairly so much more most less least few fewer little lot lots bit many enough almost nearly about exactly definitely
  absolutely certainly surely sure totally completely entirely fully truly honestly frankly actually basically really
  especially particularly generally mostly mainly partly probably possibly perhaps maybe likely apparently obviously
  clearly simply kindly gladly happily warmly sincerely personally hopefully thankfully luckily unfortunately sadly
  finally lastly firstly first second third next last previous later latest earlier early late soon sooner now nowadays
  today tonight tomorrow yesterday anytime sometime meanwhile meantime otherwise instead anyway anyhow besides moreover
  furthermore therefore thus hence indeed here there everywhere anywhere somewhere together apart ahead away back forth
  forward
  yes yeah yep nope okay ok alright please pls thanks thank thankyou thx cheers regards wishes best dear hi hey hello
  hiya greetings welcome goodbye bye congrats congratulations kudos bravo happy wow oh ah haha lol ps
  good great nice lovely wonderful fantastic excellent brilliant cool fun interesting helpful useful kind glad pleased
  excited exciting delighted grateful thankful appreciative keen eager curious sorry apologies apology afraid fine
  better worse bad hard easy quick quickly slow slowly short long brief full whole big small large new old recent
  recently current currently busy free open available possible impossible able unable ready done right wrong true
  important relevant similar different special specific general real several various certain clear simple perfect
  ideal amazing awesome impressive inspiring insightful thoughtful generous warm friendly
  hope hopes hoped hoping wish wishing wished want wants wanted wanting need needs needed needing like likes liked
  liking love loves loved loving enjoy enjoys enjoyed enjoying appreciate appreciates appreciated appreciating
  know knows knew known knowing think thinks thought thinking feel feels felt feeling believe believed guess suppose
  assume imagine wonder wondering wondered remember remembered remembering forget forgot forgotten recall understand
  understood mean means meant seem seems seemed sound sounds sounded sounding look looks looked looking see sees saw
  seen seeing watch watched read reads reading hear hears heard hearing listen listening say says said saying tell
  tells told telling ask asks asked asking answer answered reply replies replied replying respond responded responding
  response write writes wrote written writing send sends sent sending receive received receiving forward forwarded
  share shares shared sharing mention mentions mentioned mentioning note noted noting notice noticed update updates
  updated updating follow follows followed following check checks checked checking circle circling touch reach reaches
  reached reaching get gets got gotten getting give gives gave given giving take takes took taken taking make makes
  made making put puts putting keep keeps kept keeping let go goes going went gone come comes came coming bring
  brought find finds found finding try tries tried trying use uses used using work works worked working help helps
  helped helping offer offers offered offering suggest suggested suggesting recommend recommended propose proposed
  invite invited inviting join joining add added adding include included including attach attached introduce
  introduced introducing introduction intro connect connected connecting connection meet meets met meeting chat chats
  chatted chatting talk talks talked talking speak speaks spoke spoken speaking call calls called calling catch
  catches caught catching discuss discussed discussing discussion schedule scheduled scheduling arrange arranged plan
  plans planned planning book booked set setting suit suits confirm confirmed confirming move moving push
  pushed cancel reschedule postpone wait waits waited waiting expect expected expecting miss missed missing apologise
  apologize apologised apologized delay delayed congratulate celebrate celebrating mind bother worry worries worried
  care cares caring stay stays stayed staying continue continued start starts started starting begin began finish
  finished end ended close closed decide decided deciding consider considered considering explore exploring learn
  learned learnt learning explain explained show shows showed shown showing point points pointed grab grabbed have
  drop dropped dropping pop jump hop sit run running turn turned turning return returned hold holding
  time times day days week weeks weekend month months year years minute minutes hour hours moment morning afternoon
  evening night date dates slot window calendar availability schedule diary noon midday am pm
  monday tuesday wednesday thursday friday saturday sunday january february march april june july august september
  october november december
  two three four five ten fifteen twenty thirty forty half quarter couple several
  way ways thing things stuff kind sort type part side point case fact matter question questions query request favour
  favor idea ideas thought thoughts view views take opinion advice feedback input insight insights suggestion
  recommendation help support interest details detail info information news update message messages email emails mail
  note notes line lines text word words letter link file document list copy version draft reply subject
  conversation chance opportunity pleasure honour honor luck hand heads touch loop radar end start rest lunch coffee
  person people folks guys friends everyone
  `
    .trim()
    .split(/\s+/)
);
