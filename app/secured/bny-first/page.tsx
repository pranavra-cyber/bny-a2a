import { SecuredPipeline } from "@/components/secured/SecuredPipeline";
import { bnyInitiatedScript } from "@/lib/securedOutbound";

// Built on the server: every check result, signature and filter split in the walkthrough comes from the
// prototype's own code, so the page is the same on every request.
export default function Page() {
  return (
    <SecuredPipeline
      script={bnyInitiatedScript()}
      subtitle="Prototype stage · BNY starts the conversation: discover, verify, then send"
      footnote="Synthetic values. The registry lookup, the card's signature check, the domain and provider checks, and the outbound filter are the prototype's own code and run as this page is built. The card is read in-process rather than fetched over a network, Goldman's own gateway is not modeled, and mTLS and message signing run no real cryptography."
      link={{ href: "/secured", label: "See it the other way round: Goldman starts the conversation" }}
    />
  );
}
