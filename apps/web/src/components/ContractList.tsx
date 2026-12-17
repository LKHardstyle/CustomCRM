import type { Contract } from "@customcrm/shared";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useId, useState, type ReactElement } from "react";
import { api, isApiProblem } from "../api.ts";
import { contractHeading, supplyLineTerms } from "../contracts.ts";
import { formatDueDate } from "../follow-ups.ts";
import { formatPrice } from "../money.ts";
import { nextOffset, PAGE_SIZE } from "../paging.ts";
import { useMayArchiveAt } from "../signedInUser.ts";
import { ArchiveDialog } from "./ArchiveDialog.tsx";
import { ContractDialog } from "./ContractDialog.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { HistoryList } from "./HistoryList.tsx";
import { noteBody } from "./NoteField.tsx";
import { EndContractDialog } from "./PartnershipContractDialog.tsx";

/**
 * A Company's Contracts, running and ended, newest start date first. Its Owners and Admins enter
 * and edit them (the same rule the API enforces, ADR 0006); everyone else reads them.
 */
export function ContractList({
  company,
  shown,
}: {
  company: { id: string; name: string };
  /** The Contract a link pointed to, which is marked. */
  shown?: string | undefined;
}): ReactElement {
  const [entering, setEntering] = useState(false);
  const mayChange = useMayArchiveAt(company.id);
  const contracts = useInfiniteQuery({
    queryKey: ["contracts", "company", company.id],
    queryFn: ({ pageParam, signal }) =>
      api.companyContracts(company.id, { limit: PAGE_SIZE, offset: pageParam }, signal),
    initialPageParam: 0,
    getNextPageParam: nextOffset,
  });

  return (
    <section>
      <header className="page-header">
        <h2>Contracts</h2>
        {mayChange ? (
          <button
            type="button"
            onClick={() => {
              setEntering(true);
            }}
          >
            Enter contract
          </button>
        ) : null}
      </header>
      {mayChange ? null : (
        <p className="muted">
          Only this Company&apos;s Owners and Admins can enter and change its Contracts.
        </p>
      )}
      {entering ? (
        <ContractDialog
          company={company}
          onClose={() => {
            setEntering(false);
          }}
        />
      ) : null}
      {contracts.isPending ? <p>Loading…</p> : null}
      <ErrorMessage message={contracts.isError ? "Could not load Contracts." : undefined} />
      {contracts.data === undefined ? null : (
        <>
          {contracts.data.pages[0]?.total === 0 ? (
            <p className="muted">No Contracts yet.</p>
          ) : (
            <ol className="contracts">
              {contracts.data.pages
                .flatMap((page) => page.items)
                .map((contract) => (
                  <ContractItem
                    key={contract.id}
                    contract={contract}
                    company={company}
                    mayChange={mayChange}
                    shown={contract.id === shown}
                  />
                ))}
            </ol>
          )}
          {contracts.hasNextPage ? (
            <button
              type="button"
              className="secondary"
              disabled={contracts.isFetchingNextPage}
              onClick={() => {
                void contracts.fetchNextPage();
              }}
            >
              Show more
            </button>
          ) : null}
        </>
      )}
    </section>
  );
}

/** Whether it runs, has ended, or doesn't run (not started yet, or a one-time one run out). */
function status(contract: Contract): string {
  if (contract.running) return "Running";
  if (contract.endDate !== null) return `Ended ${formatDueDate(contract.endDate)}`;
  return "Not running";
}

/**
 * Archives a Contract on its own, with the version it was loaded at and an optional Note. It
 * leaves the Company's Contracts, joins the Archived view, and may change its Company's
 * Relationships.
 */
function useArchive(contract: Contract, onArchived: () => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (note: string) =>
      api.archiveContract(contract.id, { version: contract.version, ...noteBody(note) }),
    onSuccess: async () => {
      onArchived();
      await Promise.all(
        ["contracts", "archived", "history", "company", "companies"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
    onError: async (err) => {
      // Someone else changed or archived it meanwhile: show the list as it is now.
      if (isApiProblem(err, "stale-version") || isApiProblem(err, "not-found")) {
        await queryClient.invalidateQueries({ queryKey: ["contracts"] });
      }
    },
  });
}

/**
 * One Contract: its kind, term and start date, whether it runs, until when, and its lines and what
 * it is worth and the Deal it was won from, or what a partnership is about and accomplishes. One
 * that hasn't ended can be edited by those who may, and a partnership one ended; any of them can be
 * archived. Its History, and that Deal's, are shown on request.
 */
function ContractItem({
  contract,
  company,
  mayChange,
  shown,
}: {
  contract: Contract;
  company: { id: string; name: string };
  mayChange: boolean;
  /** Whether a link pointed to it. */
  shown: boolean;
}): ReactElement {
  const [editing, setEditing] = useState(false);
  const [ending, setEnding] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const archive = useArchive(contract, () => {
    setArchiving(false);
  });
  const [showHistory, setShowHistory] = useState(false);
  const [showDealHistory, setShowDealHistory] = useState(false);
  const historyId = useId();
  const dealHistoryId = useId();

  return (
    <li className="card" aria-current={shown ? "true" : undefined}>
      <h3>{contractHeading(contract)}</h3>
      {contract.kind !== "partnership" ? (
        <>
          <p>
            {status(contract)}
            {contract.runsUntil === null ? null : (
              <>
                {" · runs until "}
                <time dateTime={contract.runsUntil}>{formatDueDate(contract.runsUntil)}</time>
              </>
            )}
          </p>
          {contract.deal === null ? null : <p>Won from the Deal {contract.deal.title}</p>}
          {contract.lines.length === 0 ? null : (
            <p>
              {contract.kind === "sales"
                ? contract.lines
                    .map((line) => `${line.product.name} × ${String(line.quantity)}`)
                    .join(", ")
                : contract.lines.map((line, index) => (
                    <Fragment key={line.supply.id}>
                      {index === 0 ? null : ", "}
                      {/* Each Supply opens its page, to compare with other Suppliers. */}
                      <Link to="/supplies/$supplyId" params={{ supplyId: line.supply.id }}>
                        {line.supply.name}
                      </Link>
                      {supplyLineTerms(line, contract.currency)}
                    </Fragment>
                  ))}
            </p>
          )}
          <p>
            <strong>{formatPrice(contract.total, contract.currency)}</strong>
          </p>
        </>
      ) : (
        <>
          <p>{status(contract)}</p>
          <p className="text">
            <strong>About:</strong> {contract.about}
          </p>
          <p className="text">
            <strong>Accomplishes:</strong> {contract.accomplishes}
          </p>
        </>
      )}
      <div className="actions">
        {mayChange && contract.endDate === null ? (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setEditing(true);
            }}
          >
            Edit
          </button>
        ) : null}
        {mayChange && contract.kind === "partnership" && contract.endDate === null ? (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setEnding(true);
            }}
          >
            End
          </button>
        ) : null}
        {mayChange ? (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              archive.reset();
              setArchiving(true);
            }}
          >
            Archive
          </button>
        ) : null}
        <button
          type="button"
          className="secondary"
          aria-expanded={showHistory}
          aria-controls={historyId}
          onClick={() => {
            setShowHistory((shown) => !shown);
          }}
        >
          History
        </button>
        {contract.kind !== "sales" || contract.deal === null ? null : (
          <button
            type="button"
            className="secondary"
            aria-expanded={showDealHistory}
            aria-controls={dealHistoryId}
            onClick={() => {
              setShowDealHistory((shown) => !shown);
            }}
          >
            Deal history
          </button>
        )}
      </div>
      {editing ? (
        <ContractDialog
          company={company}
          editing={contract}
          onClose={() => {
            setEditing(false);
          }}
        />
      ) : null}
      {ending && contract.kind === "partnership" ? (
        <EndContractDialog
          contract={contract}
          onClose={() => {
            setEnding(false);
          }}
        />
      ) : null}
      {archiving ? (
        <ArchiveDialog
          title="Archive this Contract?"
          archive={archive}
          onClose={() => {
            setArchiving(false);
          }}
        >
          <p>{contractHeading(contract)}</p>
          <p>
            It disappears from every list, and no longer counts for {company.name}&apos;s
            Relationships. An Admin or an Owner of {company.name} can restore it from the Archived
            view.
          </p>
        </ArchiveDialog>
      ) : null}
      <div id={historyId}>
        {showHistory ? (
          <HistoryList
            contractId={contract.id}
            currency={contract.kind === "partnership" ? "" : contract.currency}
          />
        ) : null}
      </div>
      {contract.kind !== "sales" || contract.deal === null ? null : (
        <div id={dealHistoryId}>
          {showDealHistory ? (
            <HistoryList dealId={contract.deal.id} currency={contract.currency} />
          ) : null}
        </div>
      )}
    </li>
  );
}
