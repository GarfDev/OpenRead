# Changing an open profile

Anyone may draft a change using the public documents and synthetic test vectors. There is no registration, operator ballot, fee or peer allowlist. To propose a change, send a focused Markdown change for discussion in the repository. Keep the proposed text, test vectors, comments addressing unresolved alternatives and a dated decision together. Publishing an implementation alone does not change a profile.

1. **Draft.** Name the operation, profile and bindings. Describe scope, alternatives, byte format, negotiation, limits, cancellation, consent, retention and effects on existing readers. State who can revoke each assertion. Include a small positive transcript and ordinary refusal or absence examples.
2. **Trial.** Use explicit negotiation and keep the prior behavior available to old peers. Reserve a new capability or binding version for incompatible behavior. Record the implementation revisions, standalone checks, interop with the previous profile, measured cost, known failures and limitations. Do not reuse a wire number with new semantics.
3. **Review.** Invite implementers of both readers and sources. Record objections, changes and responses. A maintainer documents acceptance, revision requested or rejection, the rationale and any dissent. An accepted stable change needs reproducible exchange evidence, independent protocol review and all applicable safety approvals. A hold keeps it in trial. A repository decision grants no authority over any deployed peer.
4. **Maintenance.** Keep prior vectors and a migration path. Deprecation must identify affected peers, replacements, compatibility period, rollback and evidence for removing a feature. No silent downgrade after a negotiated refusal. Product version numbers and wire profiles evolve separately.

The present UPP 1 integration is a local trial. An independently authored outside implementation and the remaining reviews are outstanding.
