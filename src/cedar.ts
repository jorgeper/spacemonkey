import type { Caller } from "./methods.ts";
import { isAuthorized, validate } from "@cedar-policy/cedar-wasm/nodejs";

export type DecisionRequest = {
  subject: Caller;
  action: string;
  resource: { type: string; id: string };
  context: { rights: string[]; member: boolean; delegated: boolean; withinGrant: boolean };
};

export function actor(c: Caller): string {
  return c.kind === "owner" ? "owner" : c.kind === "agent" ? "agent:" + c.name : "person:" + c.person.id;
}

// Identifiers are checked at declaration time. No user-supplied text is interpolated.
export function engine(actions: string[]) {
  const schema = `entity Subject { rights: Set<String> }; entity Resource { member: Bool };
    ${actions.map(a => `action "${a}" appliesTo { principal: Subject, resource: Resource, context: { delegated: Bool, withinGrant: Bool } };`).join("\n")}`;
  const policies = { staticPolicies: actions.map(a => `permit(principal, action == Action::"${a}", resource)
    when { resource.member && principal.rights.contains("${a}") && (!context.delegated || context.withinGrant) };`).join("\n") };
  const check = validate({schema, policies});
  if (check.type !== "success" || check.validationErrors.length) throw Error("Invalid authorization policy");
  return (request: DecisionRequest) => {
    const principal = {type:"Subject", id:actor(request.subject)};
    const resource = {type:"Resource", id:JSON.stringify(request.resource)};
    const { rights, member, ...context } = request.context;
    try {
      const result = isAuthorized({schema, policies, principal, resource, context,
        action: {type:"Action", id:request.action}, entities:[
          {uid:principal, parents:[], attrs:{rights}}, {uid:resource, parents:[], attrs:{member}}
        ]});
      return result.type === "success" && !result.response.diagnostics.errors.length && result.response.decision === "allow";
    } catch { return false; }
  };
}
