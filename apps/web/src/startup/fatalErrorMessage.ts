import { RemoteGameAuthorityError } from "../authority/gameAuthorityClient.js";

export function fatalErrorMessage(error: unknown, context: "content" | "save") {
  if (error instanceof RemoteGameAuthorityError) {
    return {
      heading: "Online game could not continue",
      guidance: "The Official server could not complete this game action. " +
        "Reload to reconnect to your saved progress. If this repeats, share the error detail below.",
    };
  }
  return context === "save"
    ? {
        heading: "This save couldn't be opened",
        guidance: "The game stopped while opening this save. Your save has not been changed. " +
          "Reload to return to the start page, where Offline settings can export or roll back the save.",
      }
    : {
        heading: "Local content cannot start",
        guidance: "The selected local archive does not satisfy the runtime content contract. " +
          "No archive bytes were uploaded. Reload to choose another archive.",
      };
}
