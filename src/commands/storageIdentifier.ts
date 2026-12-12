import { listTextSafe, singleLineJsonString } from "../control/reviewEvidence.js";

/** Keep ordinary names readable and escape control characters in storage diagnostics. */
export const storageIdentifier = (value: string): string => listTextSafe(value) ? value : singleLineJsonString(value);
