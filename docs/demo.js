// The wallet demo. Stores, cards and offers are made up. Without this script the coffee example stays shown.
const offers = {
  coffee: { rewards: ["2% back", "5% back", "10% back"], best: 2, tag: "10%", ends: "Ends in 3 days" },
  hardware: { rewards: ["$15 back", "5% back", "No offer"], best: 0, tag: "$15", ends: "When you spend $100" },
  groceries: { rewards: ["No offer", "$10 back", "3% back"], best: 1, tag: "$10", ends: "When you spend $75" },
  shoes: { rewards: ["12% back", "20% back", "8% back"], best: 1, tag: "20%", ends: "No end date given" },
};
const cards = [...document.querySelectorAll(".card")], shelf = document.querySelector(".shelf");
document.querySelector(".stores").addEventListener("change", event => {
  const offer = offers[event.target.value];
  let behind = 1;
  cards.forEach((card, i) => { card.dataset.slot = i === offer.best ? 0 : behind++; card.querySelector("b").textContent = offer.rewards[i]; });
  shelf.querySelector("strong").textContent = offer.tag;
  shelf.querySelector("em").textContent = `Use your ${cards[offer.best].dataset.name}`;
  shelf.querySelector("small").textContent = offer.ends;
});
