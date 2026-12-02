type CustomerMasterAuth = {
  canView: (section: string) => boolean;
  canEdit: (section: string) => boolean;
  canSubEditDetails: (section: string) => boolean;
};

export function customerMasterAccess(auth: CustomerMasterAuth, isAdmin: boolean) {
  const canViewDashboard = auth.canView("w_list");
  const canEditDashboard = canViewDashboard && auth.canEdit("w_list");
  // Settings labels this legacy sub-edit field "View Customer Details (Popup)".
  const canViewCustomerDetails = canViewDashboard && auth.canSubEditDetails("w_list");
  return {
    canViewCustomerDetails,
    canEditCustomerDetails: canViewCustomerDetails && canEditDashboard,
    canEditNotes: canEditDashboard,
    canManageCustomerAccess: isAdmin,
  };
}
