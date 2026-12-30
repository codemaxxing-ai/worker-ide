import { isValidWebPushTopic } from '@joyful.tools/web-push';

import type { WebPushClient, WebPushResponse, WebPushSendOptions } from '@joyful.tools/web-push';
import type { PushNotification, PushSubscriptionInfo } from '@shared/notification-types';

const DEFAULT_TTL = 60 * 60 * 24 * 7 * 4; // 4 weeks

export function resolveWebPushTopic(notification: PushNotification): string | undefined {
	const topic = notification.topic ?? notification.tag;
	return isValidWebPushTopic(topic) ? topic : undefined;
}

export function sendNotification(
	client: WebPushClient,
	subscription: PushSubscriptionInfo,
	subject: string,
	payload: string,
	notification: PushNotification,
	options?: WebPushSendOptions,
): Promise<WebPushResponse> {
	return client.send(
		{
			payload,
			subject,
			ttl: notification.ttl ?? DEFAULT_TTL,
			urgency: notification.urgency ?? 'normal',
			topic: resolveWebPushTopic(notification),
		},
		{
			endpoint: subscription.endpoint,
			keys: {
				p256dh: subscription.key,
				auth: subscription.auth,
			},
		},
		options,
	);
}
