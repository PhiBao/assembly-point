/**
 * Answer-by-text/voice fixes: the fact slot each answer-voice requirement listens to.
 * Prompts come from the drill's fixHint; these metadata fields keep the saved fact canonical.
 */
export interface AnswerFixMeta {
  subject: string;
  predicate: string;
  category: string;
  prompt: string;
}

export const ANSWER_FIXES: Record<string, AnswerFixMeta> = {
  "D1.1": {
    subject: "Sam",
    predicate: "pickup_authorized",
    category: "school",
    prompt: "Who can collect Sam from school? Say their name, e.g. “Jules is authorized to collect Sam from school.”",
  },
  "D2.1": {
    subject: "House",
    predicate: "go_bag",
    category: "home",
    prompt: "Where is the go-bag, and what is in it? Mention water, flashlights and batteries.",
  },
  "D2.3": {
    subject: "Milo",
    predicate: "cold_weather_plan",
    category: "pets",
    prompt: "Where would Milo stay and how would he be kept warm if the heat went out for 24 hours? Mention a carrier and blankets.",
  },
  "D3.4": {
    subject: "Maya",
    predicate: "backup_contact",
    category: "contacts",
    prompt: "What is a backup way to reach Maya or a backup contact if her phone can't be reached?",
  },
  "D4.3": {
    subject: "Household",
    predicate: "phone_bank_contacts",
    category: "contacts",
    prompt: "What are your phone provider and bank contact numbers?",
  },
  "D4.4": {
    subject: "Maya",
    predicate: "trip_itinerary",
    category: "home",
    prompt: "Where are the trip itinerary and booking details kept?",
  },
  "D4.5": {
    subject: "Maya",
    predicate: "secondary_contact",
    category: "contacts",
    prompt: "Who at home has a secondary way to reach Maya without her phone?",
  },
  "D5.4": {
    subject: "House",
    predicate: "emergency_plumber",
    category: "home",
    prompt: "What is the emergency plumber's name and phone number?",
  },
  "D5.5": {
    subject: "House",
    predicate: "home_inventory",
    category: "home",
    prompt: "Where is your photo or video home inventory kept?",
  },
  "D6.1": {
    subject: "Household",
    predicate: "meeting_place",
    category: "home",
    prompt: "What is the family meeting place and the out-of-area contact?",
  },
  "D6.3": {
    subject: "Milo",
    predicate: "go_bag_carrier",
    category: "pets",
    prompt: "Where are the go-bag and Milo's pet carrier?",
  },
};

export function answerFixFor(requirementKey: string): AnswerFixMeta | null {
  return ANSWER_FIXES[requirementKey] ?? null;
}
