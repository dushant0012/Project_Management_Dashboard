// Shared adapter entry-point for any data-backed page. The implementation is
// also used by Shipping Cost Control so both surfaces keep identical behavior.
export { ShippingRowModal as ConfigurableRowModal, ConfigurableInfoCard, ConfigurableInfoCards } from "../shipping-cost-control/ShippingRowModal";
export type { CardLayoutPreset, RowModalInfoCardItem, RowModalInfoCardPosition, RowModalInfoCardSize, RowModalInfoLayoutController } from "../shipping-cost-control/ShippingRowModal";
