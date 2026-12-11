# Security Specification & Red Team Payloads

## Data Invariants
1. **Default Deny**: All unmatched paths under `/databases/{database}/documents` are rejected.
2. **Verified Identity**: Write operations require `request.auth != null && request.auth.token.email_verified == true`.
3. **Owner & Admin Access**: Non-admin users can only create, read, list, update, and delete documents where `resource.data.ownerId == request.auth.uid` (and `incoming().ownerId == request.auth.uid`). Admins (`ganesh.nettem@tevolta.com` verified or `/admins/{uid}`) have company-wide access.
4. **No Self-Promoted Privilege**: Users cannot create or update `/users/{userId}` with `role: 'admin'`, nor create `/admins/{uid}` directly without already holding admin status.
5. **PII Isolation**: Email and phone details are isolated under `/users/{userId}/private/{docId}` readable only by the owner or an admin.
6. **Path & Size Hardening**: Every document ID matches `^[a-zA-Z0-9_\-]+$` (`<= 128` chars); every string and array has strict upper bounds; `createdAt` and `updatedAt` require `request.time` server timestamps (`createdAt` immutable on update).
7. **Terminal State Locking**: Once an `Order` reaches `Completed` or `Cancelled`, non-admin users cannot mutate it.

## Dirty Dozen Payloads (Verified Denied)
1. **Shadow Field Injection**: `{ ...validProduct, isVerified: true }` -> Denied by `keys().hasOnly(...)`.
2. **Identity Spoofing on Create**: `{ ...validOrder, ownerId: "other-uid" }` -> Denied by `ownerId == request.auth.uid`.
3. **Unverified Email Admin Spoof**: `email: "ganesh.nettem@tevolta.com", email_verified: false` -> Denied by `email_verified == true`.
4. **Self-Assigned Admin Role**: `users/{uid}` with `role: "admin"` by non-admin -> Denied by `role == 'employee'` gate.
5. **Direct Admin Doc Creation**: Non-admin creating `/admins/{uid}` -> Denied by `isAdmin()`.
6. **ID Poisoning**: Document ID `"a".repeat(200)` or containing spaces/`|` -> Denied by `isValidId()`.
7. **1MB String Exhaustion**: `Product.name` with length 5000 -> Denied by `name.size() <= 200`.
8. **Unbounded Array**: `Order.items` with 150 elements -> Denied by `items.size() <= 100`.
9. **Client-Forged Timestamp**: `createdAt: "2026-01-01T00:00:00Z"` -> Denied by `createdAt == request.time`.
10. **Immortal Owner Reassignment**: Updating `ownerId` on an existing `Order` -> Denied by `incoming().ownerId == existing().ownerId`.
11. **Terminal State Bypass**: Non-admin modifying an `Order` already in `Completed` or `Cancelled` status -> Denied by terminal lock check.
12. **Blanket List Scraping**: Listing `gst_records` or `orders` without `ownerId == request.auth.uid` by non-admin -> Denied by `allow list` `resource.data.ownerId == request.auth.uid`.
