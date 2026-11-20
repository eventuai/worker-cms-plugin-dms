# Implementation plan for worker-cms-plugin-dms

## Product decision

Build an optional 0xCMS plugin for attaching versioned documents to content. A CMS page owns the editorial context and the attachment. A document has its own identity, access rules, and revision history. Multiple pages can reference the same document.

**The repository provider is still an open product decision.** Start with SharePoint Online if the first users already maintain their Word, Excel, and PowerPoint files in Microsoft 365. Choose the native D1/R2 track if 0xCMS must operate the repository itself. Implement one track for the first release. Confirm that choice before provisioning storage or registering a Microsoft application.

The target repository currently contains a README and license. This plan is the handoff for the implementation chat. The feature-sliced host is in the sibling directory `../cms`, and the plugin SDK is in `../cms-plugin`.

## First release

An authorized editor opens Documents in the CMS, selects an existing document or registers one from the chosen repository, attaches it to a page, saves, reopens the page, and opens the document. Updating the file keeps existing references valid. The first release serves authenticated staff. Public delivery and automated synchronization are later milestones.

## 1. Establish the plugin and attachment contract

- Scaffold a TypeScript Worker with the current sibling SDK, a static manifest with plugin ID `dms`, a Wrangler example, and local tests. Implement manifest discovery, tenant enrollment and revocation, authenticated admin routes, and the admin view route. Use the host's admin proxy for the Documents entry.
- Resolve the CMS tenant before constructing any client. Scope every document lookup, repository connection, and mutation to that tenant. Introduce separate permissions for browsing, registering or uploading documents, and managing the repository connection. Record the acting CMS user for changes.
- Register a plugin-owned CMS document content type. Give each document one stable CMS page UUID and a display title. Keep repository locators and credentials out of published fields. Store the attachment on the consuming page as a reference to the document UUID. Verify the host's existing page-reference field can select this type, save it, and resolve it after reload. If it needs host work, specify the smallest generic picker change before modifying the sibling project.
- Prove this path locally with a fixture document and two referring pages before integrating storage. Editing or removing one page's reference must leave the other page and the document intact.

## 2A. SharePoint connector track

1. Connect one Microsoft 365 tenant and document library per CMS tenant. Use delegated Microsoft sign-in for staff browsing, with a verified callback bound to the initiating CMS tenant and user. Keep token material in protected server-side storage. Document the Graph permissions and consent needed for the actual endpoints.
2. Build a read-only library browser. On selection, register the drive ID and item ID under the CMS document UUID. Treat the filename and browser URL as refreshable metadata. Make repeated selection of the same item resolve to the existing tenant document, including concurrent selections.
3. Open the document in Microsoft 365 with the user's own access. Let Office handle editing. Fetch the available version history through Graph on demand. Distinguish missing access, an unavailable item, and a disconnected library without exposing file metadata across users.
4. Verify with a real test library. Attach a Word file, rename it within the library, save an Office revision, and reopen it from both CMS pages. Repeat the open flow with an Excel workbook and PowerPoint deck. Test a CMS editor who lacks SharePoint access and repeat after the connection is revoked.

Microsoft references for implementation are the [driveItem resource](https://learn.microsoft.com/en-us/graph/api/resources/driveitem?view=graph-rest-1.0) and [file version history](https://learn.microsoft.com/en-us/graph/api/driveitem-list-versions?view=graph-rest-1.0).

## 2B. Native repository track

1. Use a private plugin-owned R2 bucket for immutable file revisions and plugin-owned D1 for the revision ledger. Use the CMS document UUID as the logical identity. The ledger records tenant, document UUID, revision ID, object key, byte length, media type, original filename, actor, timestamp, and upload state. Index revisions by tenant and document. Store the current revision pointer transactionally with the ledger.
2. Implement upload, upload new revision, list history, and authenticated download of a specific revision. Decide the supported file-size limit and transport before building the uploader. Stream bytes and enforce the limit server-side. Serve downloads only after checking tenant and document access.
3. Allocate an immutable object key per upload attempt. Use an idempotency key for retries. Verify storage completion before advancing the current pointer. Use a conditional update against the editor's expected revision so concurrent uploads cannot silently replace each other. Track incomplete uploads for reconciliation. Make CMS registration retryable if creation of the document record fails after bytes are stored.
4. Verify byte-for-byte retrieval of two revisions, interrupted upload recovery, retry after a lost response, concurrent updates, and cross-tenant denial. Confirm that uploading an Office file preserves it exactly. Browser-based Office co-authoring is a separate product decision.

The host also offers an administrator-approved file-prefix API for its media bucket. Before choosing that storage path, verify private read enforcement and the required cleanup lifecycle. The current plugin file contract exposes reads and writes without a delete operation.

## 3. Publication milestone

Introduce public document delivery only when an editor can explicitly release a particular revision. Store a private source reference and a separate release record containing the exact source revision and published object key. Copy the approved bytes to the publication destination. Publishing a newer page draft or editing the source file must never silently replace a released download. Define withdrawal behavior and test it against the destination's cache. SharePoint history retention is library-dependent, so a durable public release needs its own retained copy.

## Delivery and acceptance

- First pull request covers the plugin scaffold, tenant and permission checks, and the two-page attachment flow. Record the selected provider and first users' workflow in the README.
- Second pull request implements the chosen provider end to end and its failure cases. Include local setup, required bindings or Microsoft configuration, and commands for type checking and tests.
- Enable the plugin in a staging CMS and have an editor complete the first-release workflow. Verify denied access, tenant isolation, stable references, version retrieval, and host behavior after disabling the plugin. Keep production rollout and public releases as separate decisions.
