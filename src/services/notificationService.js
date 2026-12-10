const Notification = require('../models/Notification');
const User = require('../models/User');
const { getFirebaseMessaging } = require('./firebaseIdentity');
const env = require('../config/env');
const { ORDER_STATUS, NOTIFICATION_TYPE, STATUS_TO_NOTIFICATION_TYPE } = require('../config/constants');

/**
 * Notifications are a SIDE EFFECT of an order change. A failure to write one
 * must never fail (or roll back) the order operation that triggered it, so
 * every public function here swallows and logs its own errors.
 */

async function safeCreate(collegeId, data) {
  try {
    return await Notification.scopedCreate(collegeId, data);
  } catch (err) {
    if (env.nodeEnv !== 'test') {
      // eslint-disable-next-line no-console
      console.error('[notification] failed to create notification:', err.message);
    }
    return null;
  }
}

async function safePush(collegeId, recipientId, copy, order, notification) {
  try {
    const user = await User.scopedFindById(collegeId, recipientId).select('+pushTokens');
    if (!user || !user.pushTokens || user.pushTokens.length === 0) return;
    const tokens = [...new Set(user.pushTokens)];
    const response = await getFirebaseMessaging().sendEachForMulticast({
      tokens,
      notification: { title: copy.title, body: copy.message },
      data: {
        orderId: String(order._id),
        notificationId: String(notification._id),
        notificationType: notification.type,
        role: user.role,
      },
    });
    const invalidTokens = response.responses.reduce((invalid, result, index) => {
      if (
        !result.success &&
        ['messaging/invalid-registration-token', 'messaging/registration-token-not-registered'].includes(result.error?.code)
      ) {
        invalid.push(tokens[index]);
      }
      return invalid;
    }, []);
    if (invalidTokens.length > 0) {
      await User.scopedFindOneAndUpdate(
        collegeId,
        { _id: user._id },
        { $pull: { pushTokens: { $in: invalidTokens } } }
      );
    }
  } catch (err) {
    if (env.nodeEnv !== 'test') {
      // eslint-disable-next-line no-console
      console.error('[notification] push delivery failed:', err.code || err.message);
    }
  }
}

const STATUS_COPY = {
  [ORDER_STATUS.ACCEPTED]: (o) => ({
    title: 'Order accepted',
    message: `Your order ${o.orderNumber} has been accepted by the canteen.`,
  }),
  [ORDER_STATUS.REJECTED]: (o, reason) => ({
    title: 'Order rejected',
    message: `Your order ${o.orderNumber} was rejected${reason ? `: ${reason}` : '.'}`,
  }),
  [ORDER_STATUS.PREPARING]: (o) => ({
    title: 'Preparing your food',
    message: `The canteen has started preparing order ${o.orderNumber}.`,
  }),
  [ORDER_STATUS.READY]: (o) => ({
    title: 'Order ready',
    message: `Order ${o.orderNumber} is ready and waiting for a delivery person.`,
  }),
  [ORDER_STATUS.PICKED_UP]: (o) => ({
    title: 'Order picked up',
    message: `Order ${o.orderNumber} has been picked up and is on its way.`,
  }),
  [ORDER_STATUS.DELIVERED]: (o) => ({
    title: 'Order delivered',
    message: `Order ${o.orderNumber} has been delivered. Enjoy your meal!`,
  }),
  [ORDER_STATUS.CANCELLED]: (o, reason) => ({
    title: 'Order cancelled',
    message: `Order ${o.orderNumber} was cancelled${reason ? `: ${reason}` : '.'}`,
  }),
};

/**
 * Called after a successful status change. Customer is notified of every
 * change; if the order is cancelled after a delivery person was assigned, that
 * person is told too (unless they are the one who cancelled, which they can't).
 */
async function notifyStatusChange(collegeId, order, newStatus, { reason, actorId } = {}) {
  const type = STATUS_TO_NOTIFICATION_TYPE[newStatus];
  const copy = STATUS_COPY[newStatus];
  if (!type || !copy) return;
  const { title, message } = copy(order, reason);

  // Don't notify someone about an action they performed themselves (a customer
  // cancelling their own order).
  if (!actorId || String(order.customer) !== String(actorId)) {
    const notification = await safeCreate(collegeId, { recipient: order.customer, type, title, message, order: order._id });
    if (notification) await safePush(collegeId, order.customer, { title, message }, order, notification);
  }

  if (newStatus === ORDER_STATUS.CANCELLED && order.assignedDelivery) {
    const deliveryCopy = {
      title,
      message: `Order ${order.orderNumber} assigned to you was cancelled${reason ? `: ${reason}` : '.'}`,
    };
    const notification = await safeCreate(collegeId, {
      recipient: order.assignedDelivery,
      type,
      ...deliveryCopy,
      order: order._id,
    });
    if (notification) await safePush(collegeId, order.assignedDelivery, deliveryCopy, order, notification);
  }
}

async function notifyDeliveryAssigned(collegeId, order) {
  const deliveryCopy = {
    title: 'New delivery assigned',
    message: `You have been assigned order ${order.orderNumber}.`,
  };
  const deliveryNotification = await safeCreate(collegeId, {
    recipient: order.assignedDelivery,
    type: NOTIFICATION_TYPE.DELIVERY_ASSIGNED,
    ...deliveryCopy,
    order: order._id,
  });
  if (deliveryNotification) {
    await safePush(collegeId, order.assignedDelivery, deliveryCopy, order, deliveryNotification);
  }
  const customerCopy = {
    title: 'Delivery person assigned',
    message: `A delivery person has been assigned to your order ${order.orderNumber}.`,
  };
  const customerNotification = await safeCreate(collegeId, {
    recipient: order.customer,
    type: NOTIFICATION_TYPE.DELIVERY_ASSIGNED,
    ...customerCopy,
    order: order._id,
  });
  if (customerNotification) {
    await safePush(collegeId, order.customer, customerCopy, order, customerNotification);
  }
}

module.exports = { notifyStatusChange, notifyDeliveryAssigned };
