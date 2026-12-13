import { listTextSafe, singleLineJsonString } from "../control/reviewEvidence.js";
import type { StorageInspectionRefusal } from "../control/storageInspection.js";

/** Keep ordinary names readable and escape control characters in storage diagnostics. */
export const storageIdentifier = (value: string): string => listTextSafe(value) ? value : singleLineJsonString(value);

export const storageRefusalMessage = (error: StorageInspectionRefusal): string => `${storageIdentifier(error.file)}: ${error.reason}`;
