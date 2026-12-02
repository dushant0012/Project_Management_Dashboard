import { useState } from "react";
import { Truck } from "lucide-react";

const CARRIER_LOGOS = [
  { pattern: /\bups\b|united parcel service/i, name: "UPS", file: "ups.svg" },
  { pattern: /\bdhl\b/i, name: "DHL", file: "dhl.svg" },
  { pattern: /\bfed\s*ex\b|federal express/i, name: "FedEx", file: "fedex.svg" },
  { pattern: /\busps\b|united states postal/i, name: "USPS", file: "usps.svg" },
];

export function ShippingCarrier({ carrier, service, selectionOnly = false }: {
  carrier: string; service: string; selectionOnly?: boolean;
}) {
  const brand = CARRIER_LOGOS.find(item => item.pattern.test(carrier.replace(/[_-]/g, " ")));
  const [failedLogo, setFailedLogo] = useState("");
  return <div className="shipping-carrier">
    <span className="shipping-carrier-logo" aria-hidden="true">
      {brand && failedLogo !== brand.file
        ? <img src={`${import.meta.env.BASE_URL}carriers/${brand.file}`} alt="" width={36} height={24} decoding="async" onError={() => setFailedLogo(brand.file)} />
        : <Truck size={19} />}
    </span>
    <span className="shipping-carrier-details">
      <span className="shipping-cell-pill shipping-cell-teal">{carrier || "Carrier unavailable"}</span>
      <span className="mt-0.5 block text-[10px] text-dark-text3">{service || "Service unavailable"}</span>
      {selectionOnly && <span className="mt-0.5 block text-[9px] text-dark-text3">Selected; carrier acceptance unconfirmed</span>}
    </span>
  </div>;
}
