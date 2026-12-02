// Made-up rows in Shopify's order export layout, for "Try a sample Shopify export".
// One fulfilled line and one line without a SKU show how those are skipped.
export const SAMPLE_SHOPIFY_FILE = "sample-shopify-export.csv";
export const SAMPLE_SHOPIFY_EXPORT = [
  "Name,Email,Financial Status,Fulfillment Status,Lineitem quantity,Lineitem name,Lineitem sku,Lineitem fulfillment status",
  "#990001,sample1@example.com,paid,unfulfilled,1,Sample dress,1447-Sage-6,pending",
  ",,,,2,Sample dress,1240-Navy-20,pending",
  "#990002,sample2@example.com,paid,unfulfilled,1,Sample dress,MQ1772-Hunter Green-12,pending",
  "#990003,sample3@example.com,paid,unfulfilled,1,Sample dress,#GL2242X#12806 Red-M,pending",
  "#990004,sample4@example.com,paid,fulfilled,1,Sample dress,1393-Mauve-XL,fulfilled",
  "#990005,sample5@example.com,paid,unfulfilled,1,Shipping protection,,pending",
  "#990006--EXC,sample6@example.com,paid,unfulfilled,1,Sample dress,1357-Ivory-3XL,pending",
].join("\n");
