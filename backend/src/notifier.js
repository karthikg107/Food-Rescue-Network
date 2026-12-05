'use strict';

/**
 * Reservation notifications through Amazon SNS (PRD section 7, Notifications).
 * Publishing happens only when SNS_TOPIC_ARN is set. The topic's subscribers are
 * whoever the team has set up and confirmed; this code never adds subscriptions.
 * Messages describe the listing only, with no recipient names or contact details.
 * Failures are logged and never fail the reservation.
 */
function createNotifier({ topicArn, region, logger }) {
  if (!topicArn) {
    return {
      async reservationCreated(evt) {
        logger.info('notification_skipped', { reason: 'SNS_TOPIC_ARN not set', reservationId: evt.reservationId });
      },
    };
  }
  const { SNSClient, PublishCommand } = require('@aws-sdk/client-sns');
  const client = new SNSClient({ region });
  return {
    async reservationCreated(evt) {
      const message = [
        `Reservation #${evt.reservationId} confirmed (demo).`,
        `${evt.quantity} portion(s) of "${evt.listingTitle}"`,
        `Pickup at ${evt.locationName} by ${evt.pickupEnd} (UTC).`,
        `${evt.quantityAvailable} portion(s) still available.`,
      ].join('\n');
      try {
        const out = await client.send(new PublishCommand({
          TopicArn: topicArn,
          Subject: 'Food Rescue Network: reservation confirmed',
          Message: message,
        }));
        logger.info('notification_sent', { reservationId: evt.reservationId, messageId: out.MessageId });
      } catch (err) {
        logger.warn('notification_failed', { reservationId: evt.reservationId, error: err.name });
      }
    },
  };
}

module.exports = { createNotifier };
