// Testimonials shown on the landing page. Add only real quotes from real Asiko users, written as they said them
// and published with their permission. While this list is empty the page invites the first users instead.
export type Testimonial = {
  quote: string;   // the user's own words
  name: string;    // how they agreed to be named
  handle: string;  // their TikTok account, e.g. '@tokosaya'
  business: string; // e.g. 'Seller skincare'
  result?: string; // a result anyone can check, e.g. '5 video per minggu'
};
export const testimonials: Testimonial[] = [];
