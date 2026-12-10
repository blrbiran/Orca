/** A refusal by name (spec §14, Global Constraints' codes); nothing was written. */
export class FlowRefusal extends Error {
  constructor(public readonly code: string, public readonly detail = "") {
    super(detail === "" ? code : `${code}: ${detail}`);
    this.name = "FlowRefusal";
  }
}

/** A peer outage, not a rejected role or a failed scheduled occurrence. */
export class FlowCatalogueUnavailable extends Error {}
