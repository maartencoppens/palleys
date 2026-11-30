import "server-only";
import { randomUUID } from "node:crypto";
import { prisma } from "@/db/client";
import { computeTotals, DEFAULT_SIZE, priceFor, variantFor, variantLabel } from "@/core/modules/catalog/utils";
import { paymentProvider } from "@/core/modules/payments/providers";
import {
  createManualOrderPaymentLink,
  moveOrder,
  recordManualPayment,
  recordManualRefund,
} from "@/core/modules/payments/service";
import { getShopSettings } from "@/core/modules/settings/service";
import { resolveDeliveryOption } from "@/core/modules/shipping/service";
import { createToken, hashToken } from "@/core/utils/tokens";
import { attachments, DEFAULT_ATTACHMENT, editions, type Attachment, type Edition } from "@/data/options";
import { findAnimal } from "@/core/modules/animals/utils";
import { collectibleProductCode } from "@/core/modules/collectibles/utils";
import { parseProductCode, productCode } from "@/core/utils/naming";
import type { OrderStatus } from "@/db/generated/enums";
import { MANUAL_PAYMENT_PROVIDER, STOCK_PAYMENT_METHOD } from "@/data/payment-methods";
import { CURRENCY } from "@/data/pricing";
import { HANDOVER_DELIVERY } from "@/data/shipping";
import { activeQuantity, allItemsCheckedIn, checkInItemOf, ITEM_READY_PREVIEW_STATUS, OPEN_ORDER_STATUSES } from "./check-in";
import { nextOrderNumber, OrderNotFoundError } from "./service";
import { canCheckInInBatch } from "@/core/modules/batches/status";
import type { ManualOrderInput, ManualOrderResult, OrderStatusActionInput } from "./types";
import { titleWithAddons } from "@/core/modules/addons/utils";
import { requestReviewForOrder } from "@/core/modules/reviews/service";

/*
 * What only the backoffice does with orders: adding one by hand, ticking off items, moving an order along. An added
 * order uses the same tables, numbers and payment path as a website order, so everything after this (review, print
 * files, history) works the same. It is marked by Order.createdBy: the cron leaves those alone and the customer never
 * accepted the terms online, so that stays empty.
 */

/** A refusal the admin can act on; the message is shown as it is. */
export class OrderActionError extends Error {}

type LineData = {
  position: number;
  previewId: string | null;
  collectibleId: string | null;
  productCode: string;
  size: string;
  edition: string | null;
  attachment: string | null;
  animal: string | null;
  title: string;
  notes: string | null;
  quantity: number;
  unitCents: number;
  withdrawable: boolean;
};

async function resolveLines(input: ManualOrderInput) {
  const { catalog } = await getShopSettings();
  const collectibleIds = input.lines.flatMap((line) => (line.kind === "collectible" ? line.collectibleId : []));
  const collectibles = await prisma.collectible.findMany({ where: { id: { in: collectibleIds }, archivedAt: null } });

  return input.lines.map((line, index): LineData => {
    const position = index + 1;
    if (line.kind === "personalized") {
      // Also an animal that's switched off for the website: by hand we can still make it. Not one that was removed.
      const animal = findAnimal(catalog.animals, line.animal);
      if (!animal) throw new OrderActionError("Dit dier staat niet meer in de lijst");
      const variant = variantFor(line.edition, animal);
      const labels = variantLabel(line.edition, animal);
      // A keychain always goes on the keys somehow: the standard one when none was picked, as in the shop's cart.
      const attachment = line.edition === "keychain" ? (line.attachment ?? DEFAULT_ATTACHMENT) : null;
      const attachmentLabel = attachments.find((option) => option.value === attachment)?.label ?? null;
      return {
        position,
        previewId: randomUUID(),
        collectibleId: null,
        productCode: productCode({ kind: "P", edition: line.edition, attachment, animalCode: animal.code }),
        size: variant.size,
        edition: line.edition,
        attachment,
        animal: line.animal,
        title: [labels.title, labels.edition, attachmentLabel].filter(Boolean).join(" · "),
        notes: line.notes,
        quantity: line.quantity,
        unitCents: line.unitCents ?? priceFor(variant, catalog.prices),
        withdrawable: false,
      };
    }
    const collectible = collectibles.find((row) => row.id === line.collectibleId);
    if (!collectible) throw new OrderActionError("Deze collectible bestaat niet meer");
    const attachment = line.edition === "keychain" ? (line.attachment ?? DEFAULT_ATTACHMENT) : null;
    return {
      position,
      previewId: null,
      collectibleId: collectible.id,
      productCode: collectibleProductCode(collectible.number, line.edition, attachment),
      size: DEFAULT_SIZE,
      edition: line.edition,
      attachment,
      animal: null,
      title: collectible.name,
      notes: line.notes,
      quantity: line.quantity,
      // A stock order costs nothing: nobody buys it (yet).
      unitCents: input.stockOrder ? 0 : (line.unitCents ?? collectible.priceCents),
      withdrawable: !input.stockOrder,
    };
  });
}

async function resolveDelivery(input: ManualOrderInput, lines: LineData[]) {
  if (input.delivery.type === "handover") {
    return { ...HANDOVER_DELIVERY, priceCents: 0 };
  }
  const address = { country: "BE" as const, postalCode: input.delivery.postalCode };
  const items = lines.map((line) => ({ size: DEFAULT_SIZE, quantity: line.quantity }));
  const option = await resolveDeliveryOption(input.delivery.optionId, address, items);
  if (!option) throw new OrderActionError("Deze verzendoptie is niet beschikbaar");
  return { ...option, priceCents: input.delivery.priceCents ?? option.priceCents };
}

/** What a stock order is filed under: the shop itself, handed over to ourselves, nothing to pay. */
function asStockOrder(input: ManualOrderInput): ManualOrderInput {
  return {
    ...input,
    customer: { firstName: "Palleys", lastName: "Voorraad", email: null, phone: undefined },
    delivery: { type: "handover" },
    payment: { type: "later" },
    sendConfirmation: false,
    note: input.note ?? "Voorraadorder",
  };
}

export async function createManualOrder(request: ManualOrderInput, adminName: string): Promise<ManualOrderResult> {
  const input = request.stockOrder ? asStockOrder(request) : request;
  const lines = await resolveLines(input);
  const delivery = await resolveDelivery(input, lines);
  const totals = computeTotals(lines, delivery.priceCents);
  const address = input.delivery.type === "ship" ? input.delivery : null;

  if (input.payment.type === "link") {
    if (!paymentProvider.isConfigured()) throw new OrderActionError("Stripe is nog niet gekoppeld");
    if (totals.totalCents <= 0) throw new OrderActionError("Een gratis order kan niet via een betaallink betaald worden");
  }

  const order = await prisma.$transaction(async (tx) => {
    const number = await nextOrderNumber(tx);
    // Previews without photos: the admin's browser uploads those right after this, and it can be done later too.
    // No expiry: a website upload expires when it isn't bought, this one is already on an order.
    await tx.preview.createMany({
      data: lines.flatMap((line) => (line.previewId ? { id: line.previewId, expiresAt: null } : [])),
    });
    return tx.order.create({
      data: {
        number,
        createdBy: adminName,
        stockOrder: input.stockOrder,
        email: input.customer.email,
        firstName: input.customer.firstName,
        lastName: input.customer.lastName,
        phone: input.customer.phone,
        street: address?.street,
        houseNumber: address?.houseNumber,
        postalCode: address?.postalCode,
        city: address?.city,
        country: "BE",
        currency: CURRENCY,
        ...totals,
        statusTokenHash: hashToken(createToken()),
        items: { create: lines },
        shipment: {
          create: {
            provider: delivery.provider,
            deliveryOptionId: delivery.id,
            deliveryType: delivery.deliveryType,
            carrier: delivery.carrier,
            label: delivery.label,
            priceCents: delivery.priceCents,
          },
        },
        statusChanges: {
          create: {
            fromStatus: null,
            toStatus: "PENDING_PAYMENT",
            source: `admin:${adminName}`,
            note: input.note ?? "Handmatig toegevoegd",
          },
        },
      },
      select: { id: true, number: true },
    });
  });

  const previews = lines.flatMap((line, lineIndex) => (line.previewId ? { lineIndex, previewId: line.previewId } : []));
  const result: ManualOrderResult = { orderId: order.id, number: order.number, previews, paymentLinkFailed: false };

  if (input.stockOrder) {
    // Settled right away, so it goes to the print queue and into a batch like any paid order.
    await recordManualPayment(order.id, STOCK_PAYMENT_METHOD, adminName, { sendConfirmation: false });
  } else if (input.payment.type === "paid") {
    await recordManualPayment(order.id, input.payment.method, adminName, { sendConfirmation: input.sendConfirmation });
  } else if (input.payment.type === "link") {
    // The order is in the database by now. A failed link doesn't undo it: the order page can make a new one.
    try {
      await createManualOrderPaymentLink(order.id);
    } catch (error) {
      console.error(`[orders] payment link for ${order.number} failed:`, error instanceof Error ? error.message : error);
      result.paymentLinkFailed = true;
    }
  }
  console.info(`[orders] ${order.number} added by an admin (${input.stockOrder ? "stock" : input.payment.type})`);
  return result;
}

/** Ticks an item off (or undoes that). A personalised Palley has to be print-ready first. */
export async function setItemCheckIn(orderId: string, itemId: string, checked: boolean, adminName: string) {
  const item = await prisma.orderItem.findFirst({
    where: { id: itemId, orderId },
    select: {
      title: true,
      quantity: true,
      cancelledQuantity: true,
      order: { select: { status: true, batch: { select: { status: true } } } },
      preview: { select: { status: true } },
    },
  });
  if (!item) throw new OrderNotFoundError(itemId);
  if (!OPEN_ORDER_STATUSES.includes(item.order.status)) {
    throw new OrderActionError("Items afvinken kan alleen bij een betaalde order die nog niet verzonden is");
  }
  if (checked && !canCheckInInBatch(item.order.batch?.status ?? null)) {
    throw new OrderActionError("Deze order zit in een batch: afvinken kan pas als de batch terug is van JLC");
  }
  if (checked && activeQuantity(item) <= 0) throw new OrderActionError("Dit item is geannuleerd: er valt niets af te vinken");
  if (checked && item.preview && item.preview.status !== ITEM_READY_PREVIEW_STATUS) {
    throw new OrderActionError("Dit model is nog niet klaar voor print: werk eerst de preview af");
  }

  await prisma.$transaction([
    prisma.orderItem.update({
      where: { id: itemId },
      data: { checkedInAt: checked ? new Date() : null, checkedInBy: checked ? adminName : null },
    }),
    prisma.orderStatusChange.create({
      data: {
        orderId,
        fromStatus: item.order.status,
        toStatus: item.order.status,
        source: `admin:${adminName}`,
        note: `${checked ? "Afgevinkt" : "Afvinken ongedaan gemaakt"}: ${item.title}`,
      },
    }),
  ]);
  return { itemId, checked };
}

/** Moves an order along by hand. The payment path handles PAID; this handles what comes after it, and giving up on one. */
export async function updateOrderStatus(orderId: string, input: OrderStatusActionInput, adminName: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      status: true,
      items: { select: { checkedInAt: true, quantity: true, cancelledQuantity: true, preview: { select: { status: true } } } },
      payments: { select: { provider: true, status: true } },
      batchId: true,
    },
  });
  if (!order) throw new OrderNotFoundError(orderId);

  // An order in a batch goes into production with its batch (Batches → "verzonden naar JLC"), not on its own.
  if (input.status === "IN_PRODUCTION" && order.batchId) {
    throw new OrderActionError("Deze order zit in een batch: hij gaat in productie zodra de batch naar JLC is");
  }

  if (input.status === "SHIPPED") {
    const items = order.items.map(checkInItemOf);
    if (!allItemsCheckedIn(items)) throw new OrderActionError("Vink eerst alle items af");
  }
  if (input.status === "REFUNDED") {
    // Stripe refunds are made in the Stripe dashboard and come back by themselves (webhook or "Betaalstatus ophalen").
    const paidManually = order.payments.some((payment) => payment.provider === MANUAL_PAYMENT_PROVIDER && payment.status === "PAID");
    if (!paidManually) throw new OrderActionError("Terugbetalen gebeurt in het Stripe-dashboard; de order volgt vanzelf");
  }

  const moved = await moveOrder(orderId, input.status, `admin:${adminName}`, input.note);
  if (!moved) throw new OrderActionError("Deze stap kan niet vanuit de huidige status");

  // Paid by hand, so refunded by hand: the payment records it, with today's date for the sales journal.
  if (input.status === "REFUNDED") await recordManualRefund(orderId, `admin:${adminName}`);

  if (input.status === "SHIPPED") {
    await prisma.shipment.updateMany({
      where: { orderId },
      data: { shippedAt: new Date(), trackingCode: input.trackingCode },
    });
    // Picked up or handed over: it's with the customer now, so they get the review mail (once; a parcel waits until
    // it's marked as arrived).
    await requestReviewForOrder(orderId, "handed_over");
  }
  return { orderId, status: input.status };
}


/**
 * The customer withdrew their consent for marketing with their photos (art. 5.4), usually by mail. From now on the
 * retention cron treats the photos like any other order's. What was already published is the team's to take down.
 */
export async function withdrawPhotoConsent(orderId: string, adminName: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId }, select: { status: true, photoMarketingConsent: true } });
  if (!order) throw new OrderNotFoundError(orderId);
  if (!order.photoMarketingConsent) return { orderId };
  await prisma.$transaction([
    prisma.order.update({ where: { id: orderId }, data: { photoMarketingConsent: false, photoMarketingConsentAt: null } }),
    prisma.orderStatusChange.create({
      data: { orderId, fromStatus: order.status, toStatus: order.status, source: `admin:${adminName}`, note: "Toestemming foto's voor marketing ingetrokken" },
    }),
  ]);
  return { orderId };
}

/** Saves the team's notepad on an order (who picks it up, their Instagram name, ...). Not part of the order history. */
export async function updateOrderNotes(orderId: string, notes: string, adminName: string) {
  const exists = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true } });
  if (!exists) throw new OrderNotFoundError(orderId);
  const order = await prisma.order.update({
    where: { id: orderId },
    data: { adminNotes: notes || null, adminNotesUpdatedAt: new Date(), adminNotesUpdatedBy: adminName },
    select: { adminNotes: true, adminNotesUpdatedAt: true, adminNotesUpdatedBy: true },
  });
  return {
    text: order.adminNotes ?? "",
    updatedAt: order.adminNotesUpdatedAt?.toISOString() ?? null,
    updatedBy: order.adminNotesUpdatedBy,
  };
}

// ---------- Changing a Palley's edition after ordering ----------

/** Orders whose Palley can still change: open, and not at JLC yet. */
const EDITABLE_ORDER_STATUSES: OrderStatus[] = ["PENDING_PAYMENT", "PAID", "IN_PRODUCTION"];

const editionTitle = (title: string, animalLabel: string | null, edition: Edition, attachment: Attachment | null) => {
  const base = animalLabel ? `Palley ${animalLabel}` : title.split(" · ")[0];
  const editionLabel = editions.find((option) => option.value === edition)?.label ?? edition;
  const attachmentLabel = attachments.find((option) => option.value === attachment)?.label ?? null;
  return [base, editionLabel, attachmentLabel].filter(Boolean).join(" · ");
};

/**
 * The customer asked for a keychain instead of a figure (or a clip instead of a key ring) after ordering: the order
 * line of this Palley gets the new edition, product code and title. The price stays what was paid; settle any
 * difference apart. Only before the order goes to JLC, since the product code is in the print's name.
 */
export async function changePreviewEdition(previewId: string, input: { edition: Edition; attachment: Attachment | null }, adminName: string) {
  const attachment = input.edition === "keychain" ? (input.attachment ?? DEFAULT_ATTACHMENT) : null;
  const items = await prisma.orderItem.findMany({
    where: { previewId, order: { status: { in: EDITABLE_ORDER_STATUSES } } },
    select: {
      id: true,
      orderId: true,
      productCode: true,
      title: true,
      edition: true,
      attachment: true,
      animal: true,
      addons: true,
      order: { select: { status: true, batch: { select: { status: true } } } },
    },
  });
  if (items.length === 0) throw new OrderActionError("Deze Palley hoort bij geen open order");
  if (items.some((item) => item.order.batch && item.order.batch.status !== "OPEN")) {
    throw new OrderActionError("De order is al naar JLC: de uitvoering ligt vast");
  }
  const { catalog } = await getShopSettings();
  await prisma.$transaction(
    items.flatMap((item) => {
      const parsed = parseProductCode(item.productCode);
      if (!parsed || parsed.kind !== "P") throw new OrderActionError(`Onbekende productcode ${item.productCode}`);
      if (item.edition === input.edition && (item.attachment ?? null) === attachment) return [];
      const animal = findAnimal(catalog.animals, item.animal ?? "");
      const title = titleWithAddons(editionTitle(item.title, animal?.labels.nl ?? null, input.edition, attachment), item.addons);
      const before = item.title;
      return [
        prisma.orderItem.update({
          where: { id: item.id },
          data: {
            edition: input.edition,
            attachment,
            productCode: productCode({ kind: "P", edition: input.edition, attachment, animalCode: parsed.animalCode }),
            title,
          },
        }),
        prisma.orderStatusChange.create({
          data: {
            orderId: item.orderId,
            fromStatus: item.order.status,
            toStatus: item.order.status,
            source: `admin:${adminName}`,
            note: `Uitvoering aangepast op vraag van de klant: ${before} → ${title}`.slice(0, 1000),
          },
        }),
      ];
    }),
  );
  return { previewId, edition: input.edition, attachment };
}
