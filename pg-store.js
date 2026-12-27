'use strict';

/**
 * Mustajer PostgreSQL repository layer — Stage A.
 *
 * This module deliberately exposes repositories, not mutable in-memory state.
 * It never loads a database snapshot and never performs table-wide replacement.
 * Every shop-owned operation requires an explicit shopId and uses bound values.
 * No DDL is executed here; the reviewed schema is treated as read-only.
 */

const { Pool } = require('pg');
const crypto = require('node:crypto');

let pool;

const SHOP_COLUMNS = `shop_id, shop_name, logo_data, max_devices, plan_type, months, days,
  subscription_price, subscription_currency, expires_at, active, created_at, updated_at`;
const LICENSE_COLUMNS = `shop_id, id, verification_code_hash, role, device_id, active,
  created_at, activated_at, updated_at`;
const RECOVERY_COLUMNS = `request_id, shop_id, device_id, role, otp_hash, status,
  created_at, issued_at, verified_at, expires_at, failed_attempts`;
const SETTINGS_COLUMNS = `shop_id, branding, rules`;
const INVENTORY_COLUMNS = `shop_id, id, name, quantity, available, price, minimum_price`;
const SHIFT_COLUMNS = `shop_id, id, device_id, worker_name, period_key, opening_cash,
  opening_currency, status, opened_at, closed_at, closing_cash, expired_at`;
const SEQUENCE_COLUMNS = `shop_id, next_invoice_number`;
const RENTAL_COLUMNS = `shop_id, id, item_id, item_name, quantity, billing_mode, duration,
  unit_price, amount, discount_type, discount_amount, daily_discount_amount,
  fixed_discount_amount, discount_total, half_day_adjustment, customer, customer_phone,
  guarantee, start_date, end_date, start_time, end_time, currency, deposit_amount,
  gross_amount, exchange_rate, account_status, accounted_at, accounted_by,
  equipment_returned, returned_at, returned_by, return_inventory_applied, closed_at,
  status, cash_box, cash_box_name, cash_box_receiver, last_received_amount,
  last_received_at, notes, worker_name, shift_id, device_id, invoice_number, created_at, updated_at`;
const MOVEMENT_COLUMNS = `shop_id, id, rental_id, amount, currency, type, worker_name,
  cash_box_name, customer, received_at, shift_id`;
const MAINTENANCE_COLUMNS = `shop_id, id, item_id, item_name, quantity, reason, worker_name,
  shift_id, status, decided_at, decided_by, replacement_added, created_at`;
const WITHDRAWAL_COLUMNS = `shop_id, id, shift_id, amount, currency, reason, recipient,
  worker_name, status, decided_at, decided_by, created_at`;
const SESSION_COLUMNS = `shop_id, id, license_id, device_id, token_hash, role, created_at,
  expires_at, last_seen_at, revoked_at`;
const CREDENTIAL_COLUMNS = `shop_id, worker_pin_recovery_hash, worker_pin_recovery_salt,
  recovery_expires_at, failed_attempts, max_attempts, locked_until, updated_at`;
const EMERGENCY_COLUMNS = `id, shop_id, license_id, device_id, token_hash, token_salt,
  created_at, expires_at, consumed_at, revoked_at, consumed_device_id, created_by`;
const IDEM_COLUMNS = `shop_id, operation, idempotency_key, request_hash, status,
  response_status, response_body, created_at, completed_at`;

function getPool() {
  if (pool) return pool;
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: true },
    max: 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    statement_timeout: 15000,
    query_timeout: 20000,
    application_name: 'mustajer-candidate-5.0.1-repositories'
  });
  pool.on('error', () => {});
  return pool;
}

function required(value, name) {
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new TypeError(`${name} is required`);
  }
  return value;
}

function valuesFor(row, fields) {
  return fields.map(([key, fallback]) => row[key] === undefined ? fallback : row[key]);
}

function insertSql(table, columns, conflict, updateColumns) {
  const names = columns.split(',').map(x => x.trim());
  const placeholders = names.map((_, i) => `$${i + 1}`).join(', ');
  const updates = updateColumns.map(c => `${c}=EXCLUDED.${c}`).join(', ');
  return `INSERT INTO ${table} (${names.join(', ')}) VALUES (${placeholders}) ${conflict ? `ON CONFLICT (${conflict}) DO UPDATE SET ${updates}` : ''} RETURNING ${columns}`;
}

function insertDoNothingSql(table, columns) {
  const names = columns.split(',').map(x => x.trim());
  const placeholders = names.map((_, i) => `$${i + 1}`).join(', ');
  return `INSERT INTO ${table} (${names.join(', ')}) VALUES (${placeholders}) ON CONFLICT DO NOTHING RETURNING ${columns}`;
}

function makeShopRow(input) {
  return valuesFor(input, [
    ['shopId'], ['shopName'], ['logoData', null], ['maxDevices', 2], ['planType'],
    ['months', null], ['days', null], ['subscriptionPrice', 0],
    ['subscriptionCurrency', null], ['expiresAt', null], ['active', true],
    ['createdAt', new Date()], ['updatedAt', new Date()]
  ]);
}

function makeLicenseRow(shopId, input) {
  return valuesFor({ ...input, shopId }, [
    ['shopId'], ['id'], ['verificationCodeHash'], ['role'], ['deviceId', null],
    ['active', true], ['createdAt', new Date()], ['activatedAt', null], ['updatedAt', null]
  ]);
}

function makeRecoveryRow(input) {
  return valuesFor(input, [
    ['requestId'], ['shopId', null], ['deviceId'], ['role'], ['otpHash', null],
    ['status', 'pending_admin_code'], ['createdAt', new Date()], ['issuedAt', null],
    ['verifiedAt', null], ['expiresAt', null], ['failedAttempts', 0]
  ]);
}

class RepositorySession {
  constructor(client) {
    this.client = client;
  }

  query(sql, params = []) {
    return this.client.query(sql, params);
  }

  // ---- Shop identity and administration ----
  async getShop(shopId, options = {}) {
    required(shopId, 'shopId');
    const result = await this.query(`SELECT ${SHOP_COLUMNS} FROM shops WHERE shop_id=$1 LIMIT 1`, [shopId]);
    return result.rows[0] || null;
  }

  // Global admin list: caller MUST paginate until an empty page; default page size is 500.
  async listShops({ limit = 500, offset = 0 } = {}) {
    return (await this.query(`SELECT ${SHOP_COLUMNS} FROM shops ORDER BY created_at DESC LIMIT $1 OFFSET $2`, [limit, offset])).rows;
  }

  async insertShop(input) {
    // A stable shop_id is an identity claim, never an upsert: conflicts return null.
    const sql = insertDoNothingSql('shops', SHOP_COLUMNS);
    return (await this.query(sql, makeShopRow(input))).rows[0] || null;
  }

  async updateShop(shopId, patch) {
    required(shopId, 'shopId');
    const allowed = {
      shopName:'shop_name', logoData:'logo_data', maxDevices:'max_devices', planType:'plan_type',
      months:'months', days:'days', subscriptionPrice:'subscription_price',
      subscriptionCurrency:'subscription_currency', expiresAt:'expires_at', active:'active', updatedAt:'updated_at'
    };
    const entries = Object.entries(patch || {}).filter(([key]) => allowed[key]);
    if (!entries.length) return this.getShop(shopId);
    const params = [shopId];
    const sets = entries.map(([key, value]) => { params.push(value); return `${allowed[key]}=$${params.length}`; });
    return (await this.query(`UPDATE shops SET ${sets.join(', ')} WHERE shop_id=$1 RETURNING ${SHOP_COLUMNS}`, params)).rows[0] || null;
  }

  // ---- Licenses: scoped shop reads and exact hash/device lookups ----
  async getLicense(shopId, licenseId) {
    required(shopId, 'shopId'); required(licenseId, 'licenseId');
    return (await this.query(`SELECT ${LICENSE_COLUMNS} FROM licenses WHERE shop_id=$1 AND id=$2 LIMIT 1`, [shopId, licenseId])).rows[0] || null;
  }

  async listLicenses(shopId) {
    required(shopId, 'shopId');
    return (await this.query(`SELECT ${LICENSE_COLUMNS} FROM licenses WHERE shop_id=$1 ORDER BY created_at DESC`, [shopId])).rows;
  }

  // Global admin list: caller MUST paginate until an empty page; default page size is 1000.
  async listAllLicenses({ limit = 1000, offset = 0 } = {}) {
    return (await this.query(`SELECT ${LICENSE_COLUMNS} FROM licenses ORDER BY created_at DESC LIMIT $1 OFFSET $2`, [limit,offset])).rows;
  }

  async findLicenseByCodeHash(codeHash) {
    required(codeHash, 'codeHash');
    return (await this.query(`SELECT ${LICENSE_COLUMNS} FROM licenses WHERE verification_code_hash=$1 LIMIT 1`, [codeHash])).rows[0] || null;
  }

  async findLicensesByDeviceRole(deviceId, role) {
    required(deviceId, 'deviceId'); required(role, 'role');
    return (await this.query(`SELECT ${LICENSE_COLUMNS} FROM licenses WHERE device_id=$1 AND role=$2 AND active=true ORDER BY created_at DESC`, [deviceId, role])).rows;
  }

  async findLicenseByDeviceAndId(deviceId, licenseId) {
    required(deviceId, 'deviceId'); required(licenseId, 'licenseId');
    return (await this.query(`SELECT ${LICENSE_COLUMNS} FROM licenses WHERE device_id=$1 AND id=$2 AND active=true LIMIT 1`, [deviceId, licenseId])).rows[0] || null;
  }

  async insertLicense(shopId, input) {
    required(shopId, 'shopId');
    // Duplicate (shop_id,id) or verification hash must not overwrite an existing license.
    return (await this.query(insertDoNothingSql('licenses', LICENSE_COLUMNS), makeLicenseRow(shopId, input))).rows[0] || null;
  }

  async updateLicense(shopId, licenseId, patch) {
    required(shopId, 'shopId'); required(licenseId, 'licenseId');
    const allowed = { verificationCodeHash:'verification_code_hash', role:'role', deviceId:'device_id', active:'active', activatedAt:'activated_at', updatedAt:'updated_at' };
    const entries = Object.entries(patch || {}).filter(([key]) => allowed[key]);
    if (!entries.length) return this.getLicense(shopId, licenseId);
    const params = [shopId, licenseId];
    const sets = entries.map(([key, value]) => { params.push(value); return `${allowed[key]}=$${params.length}`; });
    return (await this.query(`UPDATE licenses SET ${sets.join(', ')} WHERE shop_id=$1 AND id=$2 RETURNING ${LICENSE_COLUMNS}`, params)).rows[0] || null;
  }

  // ---- Recovery: request-id first; optional shop binding ----
  async getRecovery(requestId) {
    required(requestId, 'requestId');
    return (await this.query(`SELECT ${RECOVERY_COLUMNS} FROM recovery_requests WHERE request_id=$1 LIMIT 1`, [requestId])).rows[0] || null;
  }

  // Global admin list: caller MUST paginate until an empty page; default page size is 500.
  async listPendingRecoveries({ limit = 500, offset = 0 } = {}) {
    return (await this.query(`SELECT ${RECOVERY_COLUMNS} FROM recovery_requests WHERE status IN ('pending_admin_code','code_issued') ORDER BY created_at DESC LIMIT $1 OFFSET $2`, [limit, offset])).rows;
  }

  async insertRecovery(input) {
    const row = makeRecoveryRow(input);
    return (await this.query(`INSERT INTO recovery_requests (${RECOVERY_COLUMNS})
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT(request_id) DO NOTHING RETURNING ${RECOVERY_COLUMNS}`, row)).rows[0] || null;
  }

  async bindRecoveryShop(requestId, shopId) {
    required(requestId, 'requestId'); required(shopId, 'shopId');
    return (await this.query(`UPDATE recovery_requests SET shop_id=$2 WHERE request_id=$1 AND shop_id IS NULL RETURNING ${RECOVERY_COLUMNS}`, [requestId, shopId])).rows[0] || null;
  }

  async updateRecovery(requestId, patch) {
    required(requestId, 'requestId');
    const allowed = { shopId:'shop_id', otpHash:'otp_hash', status:'status', issuedAt:'issued_at', verifiedAt:'verified_at', expiresAt:'expires_at', failedAttempts:'failed_attempts' };
    const entries = Object.entries(patch || {}).filter(([key]) => allowed[key]);
    if (!entries.length) return this.getRecovery(requestId);
    const params = [requestId];
    const sets = entries.map(([key, value]) => { params.push(value); return `${allowed[key]}=$${params.length}`; });
    return (await this.query(`UPDATE recovery_requests SET ${sets.join(', ')} WHERE request_id=$1 RETURNING ${RECOVERY_COLUMNS}`, params)).rows[0] || null;
  }

  // ---- Settings: security material is never accepted in rules JSONB ----
  async getSettings(shopId) {
    required(shopId, 'shopId');
    const row = (await this.query(`SELECT ${SETTINGS_COLUMNS} FROM shop_settings WHERE shop_id=$1 LIMIT 1`, [shopId])).rows[0];
    if (!row) return null;
    const rules = { ...(row.rules || {}) };
    for (const key of [
      'pinRecoveryHash','pinRecoverySalt','pinRecoveryExpiresAt','pinRecoveryFailedAttempts',
      'pinRecoveryMaxAttempts','pinRecoveryLockedUntil','workerPinEmergencyTokens',
      'workerPinEmergencyToken','workerPinEmergencyTokenHash','workerPinEmergencyTokenSalt'
    ]) delete rules[key];
    return { shopId: row.shop_id, branding: row.branding || {}, rules };
  }

  async putSettings(shopId, { branding = {}, rules = {} } = {}) {
    required(shopId, 'shopId');
    const safeRules = { ...(rules || {}) };
    for (const key of [
      'pinRecoveryHash','pinRecoverySalt','pinRecoveryExpiresAt','pinRecoveryFailedAttempts',
      'pinRecoveryMaxAttempts','pinRecoveryLockedUntil','workerPinEmergencyTokens',
      'workerPinEmergencyToken','workerPinEmergencyTokenHash','workerPinEmergencyTokenSalt'
    ]) delete safeRules[key];
    return (await this.query(`INSERT INTO shop_settings(shop_id,branding,rules) VALUES($1,$2::jsonb,$3::jsonb)
      ON CONFLICT(shop_id) DO UPDATE SET branding=EXCLUDED.branding,rules=EXCLUDED.rules
      RETURNING ${SETTINGS_COLUMNS}`, [shopId, JSON.stringify(branding || {}), JSON.stringify(safeRules)])).rows[0];
  }

  // ---- Inventory ----
  async listInventory(shopId) {
    required(shopId, 'shopId');
    return (await this.query(`SELECT ${INVENTORY_COLUMNS} FROM inventory_items WHERE shop_id=$1 ORDER BY id`, [shopId])).rows;
  }

  async getInventoryItem(shopId, itemId) {
    required(shopId, 'shopId'); required(itemId, 'itemId');
    return (await this.query(`SELECT ${INVENTORY_COLUMNS} FROM inventory_items WHERE shop_id=$1 AND id=$2 LIMIT 1`, [shopId, itemId])).rows[0] || null;
  }

  async upsertInventoryItem(shopId, item) {
    required(shopId, 'shopId'); required(item.id, 'item.id');
    const row = [shopId,item.id,item.name,item.quantity,item.available,item.price,item.minimumPrice ?? item.minimum_price ?? 0];
    return (await this.query(insertSql('inventory_items', INVENTORY_COLUMNS, 'shop_id, id',
      ['name','quantity','available','price','minimum_price']), row)).rows[0];
  }

  async deleteInventoryItem(shopId, itemId) {
    required(shopId, 'shopId'); required(itemId, 'itemId');
    return (await this.query(`DELETE FROM inventory_items WHERE shop_id=$1 AND id=$2 RETURNING ${INVENTORY_COLUMNS}`, [shopId,itemId])).rows[0] || null;
  }

  // ---- Shifts ----
  async listShifts(shopId, { deviceId = null, status = null } = {}) {
    required(shopId, 'shopId');
    return (await this.query(`SELECT ${SHIFT_COLUMNS} FROM shifts WHERE shop_id=$1
      AND ($2::text IS NULL OR device_id=$2) AND ($3::text IS NULL OR status=$3)
      ORDER BY opened_at DESC`, [shopId,deviceId,status])).rows;
  }

  async getShift(shopId, shiftId) {
    required(shopId, 'shopId'); required(shiftId, 'shiftId');
    return (await this.query(`SELECT ${SHIFT_COLUMNS} FROM shifts WHERE shop_id=$1 AND id=$2 LIMIT 1`, [shopId,shiftId])).rows[0] || null;
  }

  async findOpenShift(shopId, deviceId, periodKey) {
    required(shopId, 'shopId'); required(deviceId, 'deviceId'); required(periodKey, 'periodKey');
    return (await this.query(`SELECT ${SHIFT_COLUMNS} FROM shifts WHERE shop_id=$1 AND device_id=$2 AND period_key=$3 AND status='open' LIMIT 1`, [shopId,deviceId,periodKey])).rows[0] || null;
  }

  async upsertShift(shopId, shift) {
    required(shopId, 'shopId'); required(shift.id || shift.shiftId, 'shift.id');
    const id = shift.id || shift.shiftId;
    const row = [shopId,id,shift.deviceId,shift.workerName,shift.periodKey,shift.openingCash,
      shift.openingCurrency,shift.status,shift.openedAt,shift.closedAt ?? null,
      shift.closingCash ?? null,shift.expiredAt ?? null];
    return (await this.query(insertSql('shifts', SHIFT_COLUMNS, 'shop_id, id',
      ['device_id','worker_name','period_key','opening_cash','opening_currency','status','opened_at','closed_at','closing_cash','expired_at']), row)).rows[0];
  }

  async deleteShift(shopId, shiftId) {
    required(shopId, 'shopId'); required(shiftId, 'shiftId');
    return (await this.query(`DELETE FROM shifts WHERE shop_id=$1 AND id=$2 RETURNING ${SHIFT_COLUMNS}`, [shopId,shiftId])).rows[0] || null;
  }

  // ---- Invoice sequence: atomic allocation ----
  async getSequence(shopId) {
    required(shopId, 'shopId');
    return (await this.query(`SELECT ${SEQUENCE_COLUMNS} FROM shop_sequences WHERE shop_id=$1 LIMIT 1`, [shopId])).rows[0] || null;
  }

  async allocateInvoiceNumber(shopId) {
    required(shopId, 'shopId');
    const result = await this.query(`INSERT INTO shop_sequences(shop_id,next_invoice_number) VALUES($1,2)
      ON CONFLICT(shop_id) DO UPDATE SET next_invoice_number=shop_sequences.next_invoice_number+1
      RETURNING next_invoice_number-1 AS allocated_invoice_number`, [shopId]);
    return Number(result.rows[0].allocated_invoice_number);
  }

  // ---- Rentals and wallet movements ----
  async listRentals(shopId, { status = null, fromDate = null, toDate = null } = {}) {
    required(shopId, 'shopId');
    // Shop-scoped operational reads are complete; no implicit cap can hide records.
    return (await this.query(`SELECT ${RENTAL_COLUMNS} FROM rentals WHERE shop_id=$1
      AND ($2::text IS NULL OR status=$2) AND ($3::date IS NULL OR start_date >= $3)
      AND ($4::date IS NULL OR start_date <= $4) ORDER BY created_at DESC`,
      [shopId,status,fromDate,toDate])).rows;
  }

  async getRental(shopId, rentalId) {
    required(shopId, 'shopId'); required(rentalId, 'rentalId');
    return (await this.query(`SELECT ${RENTAL_COLUMNS} FROM rentals WHERE shop_id=$1 AND id=$2 LIMIT 1`, [shopId,rentalId])).rows[0] || null;
  }

  async upsertRental(shopId, r) {
    required(shopId, 'shopId'); required(r.id || r.rentalId, 'rental.id');
    const id = r.id || r.rentalId;
    const invoice = r.invoiceNumber == null ? null : Number(String(r.invoiceNumber).replace(/^INV-/i,''));
    const fields = [shopId,id,r.itemId,r.itemName,r.quantity,r.billingMode,r.duration,r.unitPrice,r.amount,
      r.discountType ?? null,r.discountAmount ?? null,r.dailyDiscountAmount ?? null,r.fixedDiscountAmount ?? null,
      r.discountTotal ?? null,r.halfDayAdjustment ?? null,r.customer ?? null,r.customerPhone ?? null,r.guarantee ?? null,
      r.startDate ?? null,r.endDate ?? null,r.startTime ?? null,r.endTime ?? null,r.currency ?? null,
      r.depositAmount ?? null,r.grossAmount ?? null,r.exchangeRate ?? null,r.accountStatus,r.accountedAt ?? null,
      r.accountedBy ?? null,!!r.equipmentReturned,r.returnedAt ?? null,r.returnedBy ?? null,
      !!r.returnInventoryApplied,r.closedAt ?? null,r.status,r.cashBox ?? null,r.cashBoxName ?? null,
      r.cashBoxReceiver ?? null,r.lastReceivedAmount ?? null,r.lastReceivedAt ?? null,r.notes ?? null,
      r.workerName ?? null,r.shiftId ?? null,r.deviceId ?? null,invoice,r.createdAt || new Date(),r.updatedAt ?? null];
    const updates = RENTAL_COLUMNS.split(',').map(s=>s.trim()).filter(c=>!['shop_id','id','invoice_number'].includes(c));
    return (await this.query(insertSql('rentals', RENTAL_COLUMNS, 'shop_id, id', updates), fields)).rows[0];
  }

  async deleteRental(shopId, rentalId) {
    required(shopId, 'shopId'); required(rentalId, 'rentalId');
    return (await this.query(`DELETE FROM rentals WHERE shop_id=$1 AND id=$2 RETURNING ${RENTAL_COLUMNS}`, [shopId,rentalId])).rows[0] || null;
  }

  async listWalletMovements(shopId, rentalId) {
    required(shopId, 'shopId'); required(rentalId, 'rentalId');
    return (await this.query(`SELECT ${MOVEMENT_COLUMNS} FROM rental_wallet_movements WHERE shop_id=$1 AND rental_id=$2 ORDER BY received_at,id`, [shopId,rentalId])).rows;
  }

  async getWalletMovement(shopId, movementId) {
    required(shopId, 'shopId'); required(movementId, 'movementId');
    return (await this.query(`SELECT ${MOVEMENT_COLUMNS} FROM rental_wallet_movements WHERE shop_id=$1 AND id=$2 LIMIT 1`, [shopId,movementId])).rows[0] || null;
  }

  async upsertWalletMovement(shopId, movement) {
    required(shopId, 'shopId'); required(movement.id, 'movement.id'); required(movement.rentalId, 'movement.rentalId');
    const row = [shopId,movement.id,movement.rentalId,movement.amount,movement.currency,movement.type,
      movement.workerName ?? null,movement.cashBoxName ?? null,movement.customer ?? null,
      movement.receivedAt || new Date(),required(movement.shiftId, 'movement.shiftId')];
    return (await this.query(insertSql('rental_wallet_movements', MOVEMENT_COLUMNS, 'shop_id, id',
      ['rental_id','amount','currency','type','worker_name','cash_box_name','customer','received_at','shift_id']), row)).rows[0];
  }

  async deleteWalletMovement(shopId, movementId) {
    required(shopId, 'shopId'); required(movementId, 'movementId');
    return (await this.query(`DELETE FROM rental_wallet_movements WHERE shop_id=$1 AND id=$2 RETURNING ${MOVEMENT_COLUMNS}`, [shopId,movementId])).rows[0] || null;
  }

  // ---- Maintenance and withdrawals ----
  async listMaintenanceReports(shopId) {
    required(shopId, 'shopId');
    return (await this.query(`SELECT ${MAINTENANCE_COLUMNS} FROM maintenance_reports WHERE shop_id=$1 ORDER BY created_at DESC`, [shopId])).rows;
  }

  async upsertMaintenanceReport(shopId, r) {
    required(shopId, 'shopId'); required(r.id, 'report.id');
    const row = [shopId,r.id,r.itemId,r.itemName,r.quantity,r.reason ?? null,r.workerName ?? null,
      r.shiftId ?? null,r.status || 'pending',r.decidedAt ?? null,r.decidedBy ?? null,r.replacementAdded ?? null,r.createdAt || new Date()];
    return (await this.query(insertSql('maintenance_reports', MAINTENANCE_COLUMNS, 'shop_id, id',
      ['item_id','item_name','quantity','reason','worker_name','shift_id','status','decided_at','decided_by','replacement_added','created_at']), row)).rows[0];
  }

  async deleteMaintenanceReport(shopId, reportId) {
    required(shopId, 'shopId'); required(reportId, 'reportId');
    return (await this.query(`DELETE FROM maintenance_reports WHERE shop_id=$1 AND id=$2 RETURNING ${MAINTENANCE_COLUMNS}`, [shopId,reportId])).rows[0] || null;
  }

  async listWithdrawals(shopId, { shiftId = null } = {}) {
    required(shopId, 'shopId');
    return (await this.query(`SELECT ${WITHDRAWAL_COLUMNS} FROM withdrawals WHERE shop_id=$1 AND ($2::text IS NULL OR shift_id=$2) ORDER BY created_at DESC`, [shopId,shiftId])).rows;
  }

  async upsertWithdrawal(shopId, w) {
    required(shopId, 'shopId'); required(w.id, 'withdrawal.id');
    const row = [shopId,w.id,w.shiftId,w.amount,w.currency,w.reason,w.recipient,w.workerName ?? null,
      w.status,w.decidedAt ?? null,w.decidedBy ?? null,w.createdAt || new Date()];
    return (await this.query(insertSql('withdrawals', WITHDRAWAL_COLUMNS, 'shop_id, id',
      ['shift_id','amount','currency','reason','recipient','worker_name','status','decided_at','decided_by','created_at']), row)).rows[0];
  }

  async deleteWithdrawal(shopId, withdrawalId) {
    required(shopId, 'shopId'); required(withdrawalId, 'withdrawalId');
    return (await this.query(`DELETE FROM withdrawals WHERE shop_id=$1 AND id=$2 RETURNING ${WITHDRAWAL_COLUMNS}`, [shopId,withdrawalId])).rows[0] || null;
  }

  // ---- Device sessions: device-scoped lookup within a shop ----
  async getDeviceSessionByTokenHash(shopId, tokenHash) {
    required(shopId, 'shopId'); required(tokenHash, 'tokenHash');
    return (await this.query(`SELECT ${SESSION_COLUMNS} FROM device_sessions WHERE shop_id=$1 AND token_hash=$2 LIMIT 1`, [shopId,tokenHash])).rows[0] || null;
  }

  async listDeviceSessions(shopId, deviceId = null) {
    required(shopId, 'shopId');
    return (await this.query(`SELECT ${SESSION_COLUMNS} FROM device_sessions WHERE shop_id=$1 AND ($2::text IS NULL OR device_id=$2) ORDER BY created_at DESC`, [shopId,deviceId])).rows;
  }

  async upsertDeviceSession(shopId, s) {
    required(shopId, 'shopId'); required(s.id, 'session.id');
    const row = [shopId,s.id,s.licenseId,s.deviceId,s.tokenHash,s.role,s.createdAt || new Date(),s.expiresAt,s.lastSeenAt ?? null,s.revokedAt ?? null];
    return (await this.query(insertSql('device_sessions', SESSION_COLUMNS, 'shop_id, id',
      ['license_id','device_id','token_hash','role','created_at','expires_at','last_seen_at','revoked_at']), row)).rows[0];
  }

  async revokeDeviceSession(shopId, sessionId, revokedAt = new Date()) {
    required(shopId, 'shopId'); required(sessionId, 'sessionId');
    return (await this.query(`UPDATE device_sessions SET revoked_at=$3 WHERE shop_id=$1 AND id=$2 RETURNING ${SESSION_COLUMNS}`, [shopId,sessionId,revokedAt])).rows[0] || null;
  }

  // ---- PIN credentials: atomic SQL-side security counters ----
  async getSecurityCredentials(shopId) {
    required(shopId, 'shopId');
    return (await this.query(`SELECT ${CREDENTIAL_COLUMNS} FROM shop_security_credentials WHERE shop_id=$1 LIMIT 1`, [shopId])).rows[0] || null;
  }

  async putSecurityCredentials(shopId, credentials) {
    required(shopId, 'shopId');
    const c = credentials || {};
    const row = [shopId,c.workerPinRecoveryHash ?? null,c.workerPinRecoverySalt ?? null,
      c.recoveryExpiresAt ?? null,Number(c.failedAttempts || 0),Number(c.maxAttempts || 5),
      c.lockedUntil ?? null,c.updatedAt || new Date()];
    return (await this.query(insertSql('shop_security_credentials', CREDENTIAL_COLUMNS, 'shop_id',
      ['worker_pin_recovery_hash','worker_pin_recovery_salt','recovery_expires_at','failed_attempts','max_attempts','locked_until','updated_at']), row)).rows[0];
  }

  async recordPinFailure(shopId, { maxAttempts = 5, lockDurationMs = 900000 } = {}) {
    required(shopId, 'shopId');
    return (await this.query(`INSERT INTO shop_security_credentials
      (shop_id,failed_attempts,max_attempts,locked_until,updated_at)
      VALUES($1,1,$2,CASE WHEN 1 >= $2 THEN NOW()+($3 * INTERVAL '1 millisecond') ELSE NULL END,NOW())
      ON CONFLICT(shop_id) DO UPDATE SET
        failed_attempts=shop_security_credentials.failed_attempts+1,
        max_attempts=$2,
        locked_until=CASE
          WHEN shop_security_credentials.failed_attempts+1 >= $2
            THEN COALESCE(shop_security_credentials.locked_until,NOW()+($3 * INTERVAL '1 millisecond'))
          ELSE shop_security_credentials.locked_until END,
        updated_at=NOW()
      RETURNING ${CREDENTIAL_COLUMNS}`, [shopId,maxAttempts,lockDurationMs])).rows[0];
  }

  async resetPinFailures(shopId) {
    required(shopId, 'shopId');
    return (await this.query(`UPDATE shop_security_credentials SET failed_attempts=0,locked_until=NULL,updated_at=NOW() WHERE shop_id=$1 RETURNING ${CREDENTIAL_COLUMNS}`, [shopId])).rows[0] || null;
  }

  // Recovery failure counter is incremented from the current database value atomically.
  async recordRecoveryFailure(requestId) {
    required(requestId, 'requestId');
    return (await this.query(`UPDATE recovery_requests SET failed_attempts=failed_attempts+1 WHERE request_id=$1 RETURNING ${RECOVERY_COLUMNS}`, [requestId])).rows[0] || null;
  }

  // ---- Emergency PIN tokens: direct table access only; never through rules JSONB ----
  async listEmergencyTokens(shopId, { licenseId = null, deviceId = null, includeRevoked = false } = {}) {
    required(shopId, 'shopId');
    return (await this.query(`SELECT ${EMERGENCY_COLUMNS} FROM worker_pin_emergency_tokens
      WHERE shop_id=$1 AND ($2::text IS NULL OR license_id=$2)
        AND ($3::text IS NULL OR device_id=$3)
        AND ($4::boolean=true OR revoked_at IS NULL)
      ORDER BY created_at DESC`, [shopId,licenseId,deviceId,includeRevoked])).rows;
  }

  async getEmergencyToken(shopId, tokenId) {
    required(shopId, 'shopId'); required(tokenId, 'tokenId');
    return (await this.query(`SELECT ${EMERGENCY_COLUMNS} FROM worker_pin_emergency_tokens WHERE shop_id=$1 AND id=$2 LIMIT 1`, [shopId,tokenId])).rows[0] || null;
  }

  async insertEmergencyToken(shopId, token) {
    required(shopId, 'shopId'); required(token.id, 'token.id');
    const row = [token.id,shopId,token.licenseId,token.deviceId,token.tokenHash,token.tokenSalt,
      token.createdAt || new Date(),token.expiresAt,token.consumedAt ?? null,token.revokedAt ?? null,
      token.consumedDeviceId ?? null,token.createdBy];
    // id is globally primary-keyed; DO NOTHING prevents cross-shop overwrite.
    return (await this.query(insertDoNothingSql('worker_pin_emergency_tokens', EMERGENCY_COLUMNS), row)).rows[0] || null;
  }

  async consumeEmergencyToken(shopId, tokenId, deviceId, consumedAt = new Date()) {
    required(shopId, 'shopId'); required(tokenId, 'tokenId'); required(deviceId, 'deviceId');
    return (await this.query(`UPDATE worker_pin_emergency_tokens SET consumed_at=$4,consumed_device_id=$3
      WHERE shop_id=$1 AND id=$2 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>$4
      RETURNING ${EMERGENCY_COLUMNS}`, [shopId,tokenId,deviceId,consumedAt])).rows[0] || null;
  }

  async revokeEmergencyToken(shopId, tokenId, revokedAt = new Date()) {
    required(shopId, 'shopId'); required(tokenId, 'tokenId');
    return (await this.query(`UPDATE worker_pin_emergency_tokens SET revoked_at=$3 WHERE shop_id=$1 AND id=$2 AND revoked_at IS NULL RETURNING ${EMERGENCY_COLUMNS}`, [shopId,tokenId,revokedAt])).rows[0] || null;
  }

  // ---- Idempotency: shop-scoped; caller must run lookup + mutation + completion in one tx ----
  async getIdempotency(shopId, operation, key, { forUpdate = false } = {}) {
    required(shopId, 'shopId'); required(operation, 'operation'); required(key, 'key');
    return (await this.query(`SELECT ${IDEM_COLUMNS} FROM idempotency_records
      WHERE shop_id=$1 AND operation=$2 AND idempotency_key=$3 ${forUpdate ? 'FOR UPDATE' : ''}`,
      [shopId,operation,key])).rows[0] || null;
  }

  async insertIdempotencyInProgress(shopId, operation, key, requestHash) {
    required(shopId, 'shopId'); required(operation, 'operation'); required(key, 'key'); required(requestHash, 'requestHash');
    return (await this.query(`INSERT INTO idempotency_records
      (shop_id,operation,idempotency_key,request_hash,status,created_at)
      VALUES($1,$2,$3,$4,'in_progress',NOW())
      ON CONFLICT(shop_id,operation,idempotency_key) DO NOTHING
      RETURNING ${IDEM_COLUMNS}`, [shopId,operation,key,requestHash])).rows[0] || null;
  }

  async completeIdempotency(shopId, operation, key, requestHash, responseStatus, responseBody) {
    required(shopId, 'shopId'); required(operation, 'operation'); required(key, 'key');
    const safeBody = redactSecrets(responseBody);
    return (await this.query(`UPDATE idempotency_records SET status='completed',request_hash=$4,
      response_status=$5,response_body=$6::jsonb,completed_at=NOW()
      WHERE shop_id=$1 AND operation=$2 AND idempotency_key=$3 AND status='in_progress'
      RETURNING ${IDEM_COLUMNS}`,
      [shopId,operation,key,requestHash,responseStatus,JSON.stringify(safeBody)])).rows[0] || null;
  }

  async deleteIdempotency(shopId, operation, key) {
    required(shopId, 'shopId'); required(operation, 'operation'); required(key, 'key');
    return (await this.query(`DELETE FROM idempotency_records WHERE shop_id=$1 AND operation=$2 AND idempotency_key=$3 RETURNING ${IDEM_COLUMNS}`, [shopId,operation,key])).rows[0] || null;
  }

  // ---- Explicitly bounded admin aggregates; no operational shop data is loaded ----
  async getAdminOverview() {
    const [shops, licenses, recoveries] = await Promise.all([
      this.query(`SELECT COUNT(*)::bigint AS total_shops,
        COUNT(*) FILTER (WHERE active=true)::bigint AS active_shops,
        COUNT(*) FILTER (WHERE active=false)::bigint AS inactive_shops FROM shops`),
      this.query(`SELECT COUNT(*)::bigint AS total_licenses,
        COUNT(*) FILTER (WHERE active=true)::bigint AS active_licenses,
        COUNT(*) FILTER (WHERE device_id IS NOT NULL)::bigint AS assigned_licenses FROM licenses`),
      this.query(`SELECT COUNT(*)::bigint AS pending_recoveries FROM recovery_requests WHERE status IN ('pending_admin_code','code_issued')`)
    ]);
    return { shops: shops.rows[0], licenses: licenses.rows[0], recoveries: recoveries.rows[0] };
  }

  async deleteShopCascade(shopId) {
    required(shopId, 'shopId');
    // The caller owns the transaction. Delete only this shop's rows, respecting FKs.
    const result = await this.query(`SELECT shop_id FROM shops WHERE shop_id=$1 FOR UPDATE`, [shopId]);
    if (!result.rowCount) return false;
    await this.query(`DELETE FROM worker_pin_emergency_tokens WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM device_sessions WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM idempotency_records WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM rental_wallet_movements WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM maintenance_reports WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM withdrawals WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM rentals WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM shifts WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM inventory_items WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM shop_security_credentials WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM shop_sequences WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM shop_settings WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM recovery_requests WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM licenses WHERE shop_id=$1`, [shopId]);
    await this.query(`DELETE FROM shops WHERE shop_id=$1`, [shopId]);
    return true;
  }
}

function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== 'object') return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (/^(verificationCode|recoveryCode|otpCode|code)$/i.test(key)) output[key] = '••••';
    else output[key] = redactSecrets(item);
  }
  return output;
}

async function withTransaction(work, { isolation = 'READ COMMITTED' } = {}) {
  if (typeof work !== 'function') throw new TypeError('work callback is required');
  if (!['READ COMMITTED','REPEATABLE READ','SERIALIZABLE'].includes(isolation)) throw new TypeError('Unsupported isolation level');
  const client = await getPool().connect();
  let began = false;
  try {
    await client.query(`BEGIN ISOLATION LEVEL ${isolation}`);
    began = true;
    const result = await work(new RepositorySession(client));
    await client.query('COMMIT');
    began = false;
    return result;
  } catch (error) {
    if (began) {
      try { await client.query('ROLLBACK'); } catch (_) {}
    }
    throw error;
  } finally {
    client.release();
  }
}

async function read(work) {
  if (typeof work !== 'function') throw new TypeError('read callback is required');
  const client = await getPool().connect();
  try {
    return await work(new RepositorySession(client));
  } finally {
    client.release();
  }
}

function deterministicRecoveryRequestId(idempotencyKey, deviceId, role) {
  required(idempotencyKey, 'idempotencyKey');
  required(deviceId, 'deviceId');
  required(role, 'role');
  const digest = crypto.createHash('sha256')
    .update(`${String(idempotencyKey)}\0${String(deviceId)}\0${String(role)}`, 'utf8')
    .digest('hex');
  return `rr_${digest}`;
}

async function close() {
  if (pool) {
    const current = pool;
    pool = undefined;
    await current.end();
  }
}

module.exports = {
  getPool,
  read,
  withTransaction,
  deterministicRecoveryRequestId,
  redactSecrets,
  close,
  RepositorySession,
  // Stage C helpers: additive, shop-scoped persistence only.
  listMaintenanceJobs: async function(shopId) { required(shopId, 'shopId'); return read(repo => repo.query('SELECT * FROM maintenance_jobs WHERE shop_id=$1 ORDER BY created_at DESC', [shopId])); },
  saveMaintenanceJob: async function(shopId, job) { required(shopId, 'shopId'); required(job?.jobId, 'jobId'); return withTransaction(repo => repo.query(`INSERT INTO maintenance_jobs(shop_id,job_id,report_id,item_id,item_name,quantity,fault_description,repair_description,repair_cost,currency,status,reported_by,repaired_by,out_at,repaired_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT(shop_id,job_id) DO UPDATE SET repair_description=EXCLUDED.repair_description,repair_cost=EXCLUDED.repair_cost,currency=EXCLUDED.currency,status=EXCLUDED.status,repaired_by=EXCLUDED.repaired_by,repaired_at=EXCLUDED.repaired_at,updated_at=now() RETURNING *`, [shopId,job.jobId,job.reportId||null,job.itemId,job.itemName,job.quantity,job.faultDescription,job.repairDescription||null,job.repairCost||0,job.currency||'YER',job.status||'open',job.reportedBy||null,job.repairedBy||null,job.outAt||new Date(),job.repairedAt||null])); },
  listAnnouncements: async function(shopId, deviceId) { required(shopId,'shopId'); required(deviceId,'deviceId'); return read(repo => repo.query(`SELECT a.*, (r.read_at IS NOT NULL) AS is_read, r.read_at FROM admin_announcements a LEFT JOIN announcement_reads r ON r.announcement_id=a.announcement_id AND r.shop_id=$1 AND r.device_id=$2 WHERE a.active=true AND (a.shop_id IS NULL OR a.shop_id=$1) ORDER BY a.created_at DESC`,[shopId,deviceId])); },
  markAnnouncementRead: async function(shopId, announcementId, deviceId) { required(shopId,'shopId'); required(announcementId,'announcementId'); required(deviceId,'deviceId'); return read(repo => repo.query(`INSERT INTO announcement_reads(announcement_id,shop_id,device_id) SELECT announcement_id,$2,$3 FROM admin_announcements WHERE announcement_id=$1 AND (shop_id IS NULL OR shop_id=$2) ON CONFLICT DO NOTHING RETURNING *`,[announcementId,shopId,deviceId])); }
};
