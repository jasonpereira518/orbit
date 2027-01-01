import { ForgetEarth } from "@/components/graph/forget-earth";
import { GraphPageSkeleton } from "@/components/loading/page-skeletons";

export default function GraphLoading() {
  return (
    <>
      <ForgetEarth />
      <GraphPageSkeleton />
    </>
  );
}
