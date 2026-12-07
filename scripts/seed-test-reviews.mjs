// Test reviews for the LOCAL database, to try out the reviews section on the homepage and /admin/customer-reviews.
//   node scripts/seed-test-reviews.mjs            # (re)places the test reviews
//   node scripts/seed-test-reviews.mjs --remove   # removes them again
// Every review needs an order: these are cancelled € 0 orders numbered TESTREVIEW-.., without items, so they stay out
// of finance, production and stock. Removing the orders removes the reviews (cascade). Refuses anything but localhost.
import "dotenv/config";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const host = new URL(process.env.DATABASE_URL ?? "postgresql://missing").hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(host)) {
  console.error(`Refusing: DATABASE_URL points at ${host}, not at the local database.`);
  process.exit(1);
}

const src = fileURLToPath(new URL("../src", import.meta.url));
const jiti = createJiti(import.meta.url, {
  alias: { "@": src, "server-only": fileURLToPath(new URL("../src/test/empty.ts", import.meta.url)) },
});
const { prisma } = await jiti.import("@/db/client");

const PREFIX = "TESTREVIEW-";
const DAY = 24 * 60 * 60 * 1000;

// Varied on purpose: short and long, line breaks, every score, with and without our reply, a long name.
const REVIEWS = [
  {
    daysAgo: 2,
    rating: 5,
    displayName: "Lotte V.",
    body: "Onze Palley van Moos is echt perfect gelukt! Zelfs het witte vlekje op zijn neus klopt. Mijn dochter neemt hem overal mee naartoe.",
    reply: "Wat fijn om te lezen, Lotte! Geef Moos een aai van ons.",
  },
  {
    daysAgo: 5,
    rating: 5,
    displayName: "Jens",
    body: "Super leuk cadeau.",
  },
  {
    daysAgo: 9,
    rating: 4,
    displayName: "Sarah De Smet",
    body: "Heel mooi gemaakt en snel geleverd.\n\nEnige minpuntje: de kleur van de staart is iets donkerder dan in het echt. Verder top!",
    reply: "Bedankt voor je eerlijke feedback, Sarah. We nemen de kleurcontrole van staarten extra onder de loep.",
  },
  {
    daysAgo: 14,
    rating: 5,
    displayName: "Emma",
    locale: "en",
    body: "Ordered one of our late cat as a memory piece. It honestly brought tears to my eyes. The detail in the face is incredible, and the packaging felt really special too. Thank you so much for the care you put into this.",
  },
  {
    daysAgo: 21,
    rating: 3,
    displayName: "Pieter-Jan Van den Bossche-Verhaegen",
    body: "Het beeldje zelf is mooi, maar het duurde langer dan verwacht voor het klaar was. Ik had graag wat vaker een update gekregen over waar mijn bestelling zat in het proces. De communicatie toen ik zelf mailde was wel vriendelijk en behulpzaam, dus daarvoor alsnog drie sterren. Misschien een idee om een statuspagina met tussenstappen te voorzien? Dan weet je als klant beter waar je aan toe bent en hoef je niet zelf te mailen.",
    reply: "Dag Pieter-Jan, sorry voor het lange wachten en bedankt voor de tip. Een statuspagina met tussenstappen staat op onze lijst!",
  },
  {
    daysAgo: 30,
    rating: 5,
    displayName: "Nora",
    body: "Tweede Palley besteld, deze keer van onze hond Bruno. Opnieuw prachtig!",
  },
  {
    daysAgo: 45,
    rating: 1,
    displayName: "Tom",
    body: "Pootje was afgebroken bij levering.",
    reply: "Dag Tom, wat vervelend! We hebben je intussen een nieuwe Palley opgestuurd. Laat zeker weten of alles nu in orde is.",
  },
  {
    daysAgo: 60,
    rating: 4,
    displayName: "Marie L.",
    body: "Mooi, origineel idee en vlot besteld. De preview vooraf was een handige extra.",
  },
  {
    daysAgo: 75,
    rating: 5,
    displayName: "Ruben & Elise",
    body: "Gekocht als verrassing voor onze kat-gekke vriendin. Ze was helemaal sprakeloos.",
  },
  {
    daysAgo: 90,
    rating: 4,
    displayName: "Hanne",
    body: "Leuk dat je eerst een preview krijgt. Het eindresultaat was nog mooier dan verwacht.",
  },
  {
    daysAgo: 120,
    rating: 5,
    displayName: "Wout",
    locale: "en",
    body: "Great quality and very friendly service. Would recommend!",
  },
  // For the backoffice: waiting for moderation, and refused.
  {
    daysAgo: 1,
    rating: 2,
    displayName: "Kevin",
    status: "PENDING",
    body: "Ik vind het resultaat niet zo gelijkend als ik had gehoopt, vooral de oren.",
  },
  {
    daysAgo: 0,
    rating: 5,
    displayName: "Ines",
    status: "PENDING",
    body: "Geweldig! Al mijn vriendinnen willen er nu ook één.",
  },
  {
    daysAgo: 3,
    rating: 1,
    displayName: "Spammer",
    status: "REJECTED",
    rejectReason: "spam",
    body: "Koop goedkope volgers op www.example.test, beste deal van het jaar!!!",
  },
];

async function remove() {
  const { count } = await prisma.order.deleteMany({ where: { number: { startsWith: PREFIX } } });
  return count;
}

try {
  const removed = await remove();
  if (process.argv.includes("--remove")) {
    console.log(`Removed ${removed} test orders and their reviews on ${host}.`);
  } else {
    const now = Date.now();
    for (const [index, review] of REVIEWS.entries()) {
      const createdAt = new Date(now - review.daysAgo * DAY);
      const status = review.status ?? "PUBLISHED";
      const [firstName, ...rest] = review.displayName.split(" ");
      await prisma.order.create({
        data: {
          id: randomUUID(),
          number: `${PREFIX}${String(index + 1).padStart(2, "0")}`,
          status: "CANCELLED",
          firstName,
          lastName: rest.join(" ") || "Test",
          email: `review-test-${index + 1}@example.test`,
          country: "BE",
          subtotalCents: 0,
          shippingCents: 0,
          vatCents: 0,
          totalCents: 0,
          locale: review.locale ?? "nl",
          statusTokenHash: createHash("sha256").update(randomBytes(32)).digest("hex"),
          createdAt,
          review: {
            create: {
              rating: review.rating,
              body: review.body,
              displayName: review.displayName,
              locale: review.locale ?? "nl",
              status,
              rejectReason: review.rejectReason ?? null,
              moderatedBy: status === "PENDING" ? null : "Testdata",
              moderatedAt: status === "PENDING" ? null : createdAt,
              reply: review.reply ?? null,
              repliedBy: review.reply ? "Testdata" : null,
              repliedAt: review.reply ? createdAt : null,
              createdAt,
            },
          },
        },
      });
    }
    const published = REVIEWS.filter((r) => (r.status ?? "PUBLISHED") === "PUBLISHED").length;
    console.log(`Seeded ${REVIEWS.length} test reviews on ${host} (${published} published, the rest for the backoffice).`);
  }
} finally {
  await prisma.$disconnect();
}
