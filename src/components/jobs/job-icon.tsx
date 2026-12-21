"use client";

import { CalendarDays, FileSpreadsheet, FileText, Mail, MessageCircle, Orbit, Users } from "lucide-react";
import { GoogleMark, LinkedInMark, MicrosoftMark } from "@/components/settings/provider-marks";
import { NoteSourceMark } from "@/components/capture/note-source-mark";
import type { JobIconKey } from "@/lib/jobs/job-visual";
import { cn } from "@/lib/utils";

/**
 * The icon for what a job is working on: the source's own mark where Orbit already draws
 * one, otherwise a line icon. Decorative: the job's title always names it in words.
 */
export function JobIcon({ icon, className }: { icon: JobIconKey; className?: string }) {
  return (
    <span aria-hidden="true" className={cn("inline-flex shrink-0 items-center justify-center", className)}>
      <Glyph icon={icon} />
    </span>
  );
}

function Glyph({ icon }: { icon: JobIconKey }) {
  const fill = "size-full";
  switch (icon) {
    case "linkedin":
      return <LinkedInMark className={fill} />;
    case "google":
      return <GoogleMark className={fill} />;
    case "microsoft":
      return <MicrosoftMark className={fill} />;
    case "drive":
      return <NoteSourceMark source="drive" className={fill} />;
    case "orbit":
      return <NoteSourceMark source="orbit" className={fill} />;
    case "contacts-file":
      return <FileSpreadsheet className={fill} />;
    case "messages":
      return <MessageCircle className={fill} />;
    case "mail":
      return <Mail className={fill} />;
    case "calendar":
      return <CalendarDays className={fill} />;
    case "page":
      return <FileText className={fill} />;
    case "people":
      return <Users className={fill} />;
    case "planet":
      return <Orbit className={fill} />;
  }
}
