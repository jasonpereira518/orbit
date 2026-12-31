"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { Share, X } from "lucide-react";
import { drawPicture } from "@/components/graph/earth/draw-picture";
import { EARTH_PILL, EARTH_ROUND } from "@/components/graph/earth/earth-look";
import type { Scene } from "@/components/graph/earth/earth-scene";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { headline } from "@/lib/earth/earth-picture";
import type { EarthData } from "@/lib/earth/earth-types";
import { cn } from "@/lib/utils";

const NAME = "my-earth.png";
const BUTTON = "tap-target relative inline-flex h-10 flex-1 items-center justify-center rounded-full px-4 text-sm font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-night-gold/70 focus-visible:ring-offset-2 focus-visible:ring-offset-night-surface disabled:opacity-50";
const GOLD = `${BUTTON} bg-night-gold text-night-sky hover:bg-night-gold/90`;
const PLAIN = `${BUTTON} border border-white/20 text-white hover:bg-white/10`;

/** The fourth round button: a picture of your Earth, made here and sent nowhere. */
export function EarthShare({ data, scene }: { data: EarthData; scene: RefObject<Scene | null> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label="Share your Earth" title="Share" aria-haspopup="dialog" onClick={() => setOpen(true)} className={EARTH_ROUND}>
        <Share className="size-4" aria-hidden />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent showCloseButton={false} overlayClassName="bg-night-sky/70" className="dark gap-3 rounded-2xl border border-white/15 bg-night-surface text-white ring-0 sm:max-w-[26rem]">
          <Picture data={data} scene={scene} />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Whether this is a device whose own share menu is where people send things from. Computers have one too, and nobody looks there. */
function sharesFiles() {
  return window.matchMedia("(pointer: coarse)").matches && Boolean(navigator.canShare?.({ files: [new File([""], NAME, { type: "image/png" })] }));
}
const copiesPictures = () => typeof ClipboardItem !== "undefined" && Boolean(navigator.clipboard?.write);

function Picture({ data, scene }: { data: EarthData; scene: RefObject<Scene | null> }) {
  const [phone] = useState(sharesFiles);
  const [copies] = useState(copiesPictures);
  const [tries, setTries] = useState(0);
  const [made, setMade] = useState<{ file: File; url: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [says, setSays] = useState("");
  const titleRef = useRef<HTMLHeadingElement>(null);
  const textRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const stop = new AbortController();
    let url = "";
    const font = (el: HTMLElement | null) => getComputedStyle(el!).fontFamily;
    drawPicture(data, scene.current?.turned() ?? null, { words: font(titleRef.current), names: font(textRef.current) }, stop.signal).then(
      (blob) => {
        if (stop.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setMade({ file: new File([blob], NAME, { type: "image/png" }), url });
      },
      () => stop.signal.aborted || setFailed(true)
    );
    return () => {
      stop.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [data, scene, tries]);
  useEffect(() => {
    if (!copied) return;
    const back = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(back);
  }, [copied]);

  function save() {
    const link = document.createElement("a");
    link.href = made!.url;
    link.download = NAME;
    document.body.append(link);
    link.click();
    link.remove();
  }
  async function copy() {
    setSays("");
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": made!.file })]);
      setCopied(true);
    } catch {
      setSays("That didn’t copy. Save it instead.");
    }
  }
  async function share() {
    setSays("");
    try {
      await navigator.share({ files: [made!.file] });
    } catch (err) {
      // Closing the menu without choosing arrives as an error too.
      if (!(err instanceof DOMException && err.name === "AbortError")) setSays("That didn’t open. Save it instead.");
    }
  }

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <DialogTitle ref={titleRef} className="text-xl font-normal leading-tight">
          Share your Earth
        </DialogTitle>
        <DialogClose aria-label="Close" className="tap-target relative -mr-1 inline-flex size-7 items-center justify-center rounded-full text-white/70 outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-night-gold/70">
          <X className="size-4" aria-hidden />
        </DialogClose>
      </div>
      {/* As tall as the window leaves room for, so the buttons are never below its edge. */}
      <div className="relative mx-auto aspect-4/5 w-[min(100%,calc((100dvh-13.5rem)*0.8))] overflow-hidden rounded-xl border border-white/10 bg-night-sky">
        {made ? (
          // eslint-disable-next-line @next/next/no-img-element -- made in this browser a moment ago: there is nothing for the image server to do
          <img src={made.url} alt={`Your Earth: ${headline(data.places).join(" ")}`} className="size-full animate-in fade-in-0 duration-base" />
        ) : failed ? (
          <div role="alert" className="grid size-full place-content-center justify-items-center gap-3 px-6 text-center text-white/80">
            Couldn’t make the picture.
            <button
              type="button"
              onClick={() => {
                setFailed(false);
                setTries(tries + 1);
              }}
              className={EARTH_PILL}
            >
              Try again
            </button>
          </div>
        ) : (
          <p role="status" className="grid size-full place-items-center text-white/65">
            Making your picture…
          </p>
        )}
      </div>
      <DialogDescription ref={textRef} className="text-xs text-white/65">
        Cities and counts only. No names of people.
      </DialogDescription>
      <div className="flex gap-2">
        {phone && (
          <button type="button" disabled={!made} onClick={() => void share()} className={GOLD}>
            Share
          </button>
        )}
        <button type="button" disabled={!made} onClick={save} className={phone ? PLAIN : GOLD}>
          Save picture
        </button>
        {!phone && copies && (
          <button type="button" disabled={!made} onClick={() => void copy()} className={PLAIN}>
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>
      <p role="status" className={cn("text-xs text-white/80", !says && "sr-only")}>
        {says || (copied ? "Copied" : "")}
      </p>
    </>
  );
}
