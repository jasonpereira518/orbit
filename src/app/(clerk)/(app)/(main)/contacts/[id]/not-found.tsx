import Link from "next/link";
import { OrbitArt } from "@/components/brand/orbit-art";
import { buttonVariants } from "@/components/ui/button";

/**
 * A contact link that leads nowhere: a mistyped or cut-off address, or someone who has
 * since been deleted. Drawn inside the app shell, unlike the root 404.
 */
export default function ContactNotFound() {
  return (
    <div className="mx-auto flex min-h-[50dvh] max-w-lg flex-col items-center justify-center gap-4 px-6 py-16 text-center">
      <OrbitArt name="black_hole" size={96} />
      <h1 className="font-heading text-3xl tracking-tight text-ink">
        We couldn’t find that person
      </h1>
      <p className="text-muted-foreground">They may have been merged or deleted.</p>
      <Link href="/contacts" className={buttonVariants()}>
        Back to Contacts
      </Link>
    </div>
  );
}
