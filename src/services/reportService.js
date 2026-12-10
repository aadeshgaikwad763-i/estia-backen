const Order = require('../models/Order');
const { getBusinessDayRange, parseBusinessDate } = require('../utils/businessTime');
const { paiseToRupees } = require('../utils/money');
const { ORDER_STATUS, ACTIVE_STATUSES, BUSINESS_TIMEZONE } = require('../config/constants');

/**
 * Canteen dashboard numbers. Definitions (also in API_CONTRACT.md):
 *  - totalOrders      every order ever placed in this college
 *  - pendingOrders    status PLACED (waiting for accept/reject)
 *  - activeOrders     ACCEPTED, PREPARING, READY, ASSIGNED or PICKED_UP
 *  - completedOrders  status DELIVERED
 *  - todaysOrders     orders CREATED during the IST business day
 *  - todaysRevenue    sum of totalAmount of orders DELIVERED during the IST
 *                     business day (rupees). Rejected/cancelled/undelivered
 *                     orders never count as revenue.
 */
async function getDashboard(collegeId, { date, now = new Date() } = {}) {
  const day = (date && parseBusinessDate(date)) || getBusinessDayRange(now);

  const [byStatus, todaysOrders, todayRevenueAgg] = await Promise.all([
    Order.scopedAggregate(collegeId, [{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Order.scopedCount(collegeId, { createdAt: { $gte: day.start, $lt: day.end } }),
    Order.scopedAggregate(collegeId, [
      { $match: { status: ORDER_STATUS.DELIVERED, deliveredAt: { $gte: day.start, $lt: day.end } } },
      { $group: { _id: null, totalPaise: { $sum: '$totalAmountPaise' }, count: { $sum: 1 } } },
    ]),
  ]);

  const counts = {};
  for (const row of byStatus) counts[row._id] = row.count;
  const n = (status) => counts[status] || 0;

  const totalOrders = Object.values(counts).reduce((a, b) => a + b, 0);
  const revenue = todayRevenueAgg[0] || { totalPaise: 0, count: 0 };

  return {
    date: day.date,
    timezone: day.timezone,
    totalOrders,
    pendingOrders: n(ORDER_STATUS.PLACED),
    activeOrders: ACTIVE_STATUSES.reduce((sum, s) => sum + n(s), 0),
    completedOrders: n(ORDER_STATUS.DELIVERED),
    rejectedOrders: n(ORDER_STATUS.REJECTED),
    cancelledOrders: n(ORDER_STATUS.CANCELLED),
    todaysOrders,
    todaysCompletedOrders: revenue.count,
    todaysRevenue: paiseToRupees(revenue.totalPaise),
    statusBreakdown: counts,
  };
}

/**
 * Sales = orders DELIVERED inside the window (grouped by deliveredAt, IST).
 * period 'daily'   -> one row per IST day   (key YYYY-MM-DD)
 * period 'monthly' -> one row per IST month (key YYYY-MM)
 * Only days/months that have sales are returned.
 */
async function getSalesReport(collegeId, { period = 'daily', from, to } = {}) {
  const fmt = period === 'monthly' ? '%Y-%m' : '%Y-%m-%d';
  const match = { status: ORDER_STATUS.DELIVERED, deliveredAt: { $ne: null } };
  if (from || to) {
    match.deliveredAt = {};
    if (from) match.deliveredAt.$gte = from;
    if (to) match.deliveredAt.$lt = to;
  }
  const rows = await Order.scopedAggregate(collegeId, [
    { $match: match },
    {
      $group: {
        _id: { $dateToString: { format: fmt, date: '$deliveredAt', timezone: BUSINESS_TIMEZONE } },
        orders: { $sum: 1 },
        items: { $sum: '$itemCount' },
        totalPaise: { $sum: '$totalAmountPaise' },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  const data = rows.map((r) => ({
    period: r._id,
    orders: r.orders,
    itemsSold: r.items,
    totalSales: paiseToRupees(r.totalPaise),
  }));
  const totalPaise = rows.reduce((a, r) => a + r.totalPaise, 0);
  return {
    period,
    timezone: BUSINESS_TIMEZONE,
    rows: data,
    summary: {
      orders: rows.reduce((a, r) => a + r.orders, 0),
      totalSales: paiseToRupees(totalPaise),
    },
  };
}

/** Best-selling foods among DELIVERED orders (uses the order's name/price snapshots). */
async function getFoodStats(collegeId, { from, to, limit = 10 } = {}) {
  const match = { status: ORDER_STATUS.DELIVERED };
  if (from || to) {
    match.deliveredAt = {};
    if (from) match.deliveredAt.$gte = from;
    if (to) match.deliveredAt.$lt = to;
  }
  const rows = await Order.scopedAggregate(collegeId, [
    { $match: match },
    { $unwind: '$items' },
    {
      $group: {
        _id: '$items.food',
        name: { $last: '$items.name' },
        quantitySold: { $sum: '$items.quantity' },
        revenuePaise: { $sum: '$items.lineTotalPaise' },
      },
    },
    { $sort: { quantitySold: -1, _id: 1 } },
    { $limit: limit },
  ]);
  return rows.map((r) => ({
    foodId: r._id,
    name: r.name,
    quantitySold: r.quantitySold,
    revenue: paiseToRupees(r.revenuePaise),
  }));
}

async function getFoodRatings(collegeId) {
  const rows = await Order.scopedAggregate(collegeId, [
    { $match: { status: ORDER_STATUS.DELIVERED, 'rating.stars': { $gte: 1 } } },
    { $unwind: '$items' },
    {
      $group: {
        _id: '$items.food',
        name: { $last: '$items.name' },
        average: { $avg: '$rating.stars' },
        ratingCount: { $sum: 1 },
      },
    },
    { $sort: { ratingCount: -1, _id: 1 } },
  ]);
  return rows.map((row) => ({
    foodId: row._id,
    name: row.name,
    averageRating: Math.round(row.average * 10) / 10,
    ratingCount: row.ratingCount,
  }));
}

module.exports = { getDashboard, getSalesReport, getFoodStats, getFoodRatings };
