import type { Key, T } from "./i18n";
import { ACCOUNT_KINDS } from "./account-kinds";

const ERRORS = ["err_acc_kind", "err_acc_name", "err_acc_code", "err_acc_code_used", "err_acc_name_used", "err_acc_parent_pick", "err_acc_parent_type", "err_acc_currency", "err_forbidden", "err_generic"] as const;

/** The words of the account picker: account types, and the "+ Add new account" form. */
export function pickerLabels(t: T) {
  return {
    kinds: Object.fromEntries(ACCOUNT_KINDS.map((k) => [k, t(`acck_${k}` as Key)])),
    add: t("acc_pick_add"), search: t("acc_pick_search"), noMatch: t("acc_pick_none"), account: t("account"), type: t("type"), currency: t("currency"), curBankOnly: t("acc_cur_bank_only"), curForeign: t("acc_cur_foreign"), curAdded: t("acc_cur_added"), close: t("close"), title: t("acc_pick_title"), kind: t("acc_pick_kind"), code: t("acc_number"), codeHelp: t("acc_pick_code_help"),
    name: t("name"), save: t("save"), cancel: t("cancel"), choose: t("choose"), subOf: t("acc_parent"), subChoose: t("acc_parent_choose"),
    errors: Object.fromEntries(ERRORS.map((e) => [e, t(e as Key)])),
  };
}
