/**
 * How Cosmo is told to say a name (src/lib/voice/say-as.ts): Deepgram's inline markup, word by
 * word when the guess lines up, the caps a guess must pass, and that stripping the markup gives
 * back exactly the line Orbit wrote. Pure.
 */
import { checker } from "./smoke/check";
import { SAY_AS_MAX_IPA, nameSounds, sayAs, sayAsMarkup, withSayAs } from "../src/lib/voice/say-as";
import { stripSayAs } from "../src/lib/voice/caption-pace";

const t = checker();

t.check("markup is Deepgram's escaped override", sayAsMarkup({ word: "Nguyen", ipa: "ˈwɪn" }) === '\\{"word": "Nguyen", "pronounce": "ˈwɪn"\\}');
t.check("word by word when the guess has one IPA word per name word",
  JSON.stringify(nameSounds("Siobhan Nguyen", "ʃɪˈvɔn ˈwɪn")) === JSON.stringify([{ word: "Siobhan", ipa: "ʃɪˈvɔn" }, { word: "Nguyen", ipa: "ˈwɪn" }]));
t.check("the whole name as one when it doesn't", JSON.stringify(nameSounds("Siobhan Nguyen", "ʃɪˈvɔnwɪn")) === JSON.stringify([{ word: "Siobhan Nguyen", ipa: "ʃɪˈvɔnwɪn" }]));
t.check("no guess, no sounds", nameSounds("Ada", null).length === 0 && sayAs("Ada", null) === null);
t.check("the 128-character cap", nameSounds("A".repeat(20), "ə".repeat(SAY_AS_MAX_IPA + 1)).length === 0 && nameSounds("A".repeat(20), "ə".repeat(SAY_AS_MAX_IPA)).length === 1);
t.check("the 10x-the-word cap", nameSounds("Li", "l".repeat(21)).length === 0 && nameSounds("Li", "l".repeat(20)).length === 1);
t.check("one bad word drops the whole guess", nameSounds("Ada Li", `ˈeɪdə ${"l".repeat(21)}`).length === 0);
t.check("quotes, backslashes and braces never reach the markup",
  nameSounds('Ada "Bo"', "ˈeɪdə boʊ").length === 0 && nameSounds("Ada", 'ˈeɪdə"}').length === 0 && nameSounds("Ada", "ˈeɪ\\də").length === 0);
t.check("sayAs marks every word", sayAs("Siobhan Nguyen", "ʃɪˈvɔn ˈwɪn") === '\\{"word": "Siobhan", "pronounce": "ʃɪˈvɔn"\\} \\{"word": "Nguyen", "pronounce": "ˈwɪn"\\}');

const sounds = [...nameSounds("Siobhan Nguyen", "ʃɪˈvɔn ˈwɪn"), { word: "Nguyen-Ray", ipa: "ˈwɪn ˈreɪ" }];
const line = "Heads up: you meet Siobhan Nguyen and Ms. Nguyen-Ray in 5 minutes. Siobhanna isn't her.";
const marked = withSayAs(line, sounds);
t.check("only whole words are marked, longest first",
  marked.includes('\\{"word": "Nguyen-Ray"') && marked.includes("Siobhanna") && (marked.match(/\\\{/g) ?? []).length === 3, marked);
t.check("stripping gives back exactly the line Orbit wrote (the read-back match)", stripSayAs(marked) === line);
t.check("no sounds, untouched", withSayAs(line, []) === line);

t.done("say-as smoke tests");
