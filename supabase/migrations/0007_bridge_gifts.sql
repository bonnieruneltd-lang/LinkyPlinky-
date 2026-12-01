-- ============================================================================
--  ItemBridge :: migration 0007 - gifting to other accounts
--
--  A transfer addressed to *another* account cannot simply be claimed: the
--  receiving server decides whether gifts may land on it at all, and how much
--  human approval is needed. Those two questions are answered by
--  `servers.gift_policy` (on the receiving server) and `servers.allow_gifts`
--  (on the sending server).
--
--  Note: new enum labels are added here and only *used* from migration 0008,
--  because PostgreSQL forbids using a value added in the same transaction.
-- ============================================================================

begin;

alter type bridge.transfer_status add value if not exists 'awaiting_approval';
alter type bridge.transfer_status add value if not exists 'rejected';

-- Receiving side: what does this server require before a gift becomes claimable?
--   open              - accept gifts automatically (the old behaviour)
--   require_recipient - the recipient must run /bridge accept <key>
--   require_staff     - a staff member must run /bridge approve <key>
--   deny              - this server refuses gifts entirely
-- Sending side: may players on this server address items to another account?
alter table bridge.servers
  add column if not exists gift_policy text not null default 'require_recipient',
  add column if not exists allow_gifts boolean not null default true;

alter table bridge.servers drop constraint if exists servers_gift_policy_check;
alter table bridge.servers
  add constraint servers_gift_policy_check
  check (gift_policy in ('open', 'require_recipient', 'require_staff', 'deny'));

-- Approval trail on the transfer itself.
alter table bridge.transfers
  add column if not exists requires_approval  boolean not null default false,
  add column if not exists approved_at        timestamptz,
  add column if not exists approved_by        uuid references bridge.players (uuid),
  add column if not exists approved_by_server text references bridge.servers (id),
  add column if not exists rejected_at        timestamptz,
  add column if not exists rejection_reason   text
  ;

create index if not exists transfers_awaiting_approval_idx
  on bridge.transfers (recipient_uuid, created_at desc)
  where requires_approval and approved_at is null;

commit;
