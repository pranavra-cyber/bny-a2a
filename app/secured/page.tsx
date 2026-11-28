import { SecuredPipeline } from "@/components/secured/SecuredPipeline";

export default function Page() {
  return <SecuredPipeline link={{ href: "/secured/bny-first", label: "See it the other way round: BNY starts the conversation" }} />;
}
