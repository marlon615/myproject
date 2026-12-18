// The sample restaurant used for demos: /r/demo, owner link key "demo-owner", kitchen link key "demo-kitchen".
import { sha256, nowMs } from './util.js';

export const DEMO = {
  slug: 'demo',
  name: 'The Copper Pot',
  welcome_line: 'Fresh, home-style cooking, made to order.',
  google_review_url: 'https://www.google.com/search?q=The+Copper+Pot+reviews',
  friend_reward: 'A free main course (up to $18) when your friend comes in',
  birthday_gift: 'A free dessert of your choice and a birthday song from the team',
  offers: ['A fresh-baked muffin', 'A small pasta plate', 'A blended fruit juice'],
  sections: [
    ['Starters', [
      ['Crispy Calamari', 'Lightly battered calamari with lemon and garlic aioli.', 1250, 'squid, flour, egg, garlic, lemon, mayonnaise, salt, vegetable oil', 'fried', 0],
      ['Garden Salad', 'Mixed greens, cherry tomatoes, cucumber and honey lime dressing.', 900, 'lettuce, cherry tomatoes, cucumber, red onion, lime, honey, olive oil', 'vegetarian, healthy', 0],
      ['Coconut Shrimp', 'Golden shrimp in a coconut crust with sweet chili sauce.', 1450, 'shrimp, coconut, flour, egg, breadcrumbs, chili, sugar, vegetable oil', 'fried', 0],
      ['Soup of the Day', 'Ask what the chef made today.', 800, '', '', 0],
    ]],
    ['Chicken', [
      ['Jerk Chicken', 'Slow-grilled over pimento wood with our house jerk rub. Our most loved plate.', 1695, 'chicken, scotch bonnet pepper, allspice, thyme, garlic, scallion, ginger, brown sugar, soy sauce, lime', 'grilled, spicy', 1],
      ['Southern Fried Chicken', 'Buttermilk-brined and fried crisp, with honey hot sauce.', 1595, 'chicken, buttermilk, flour, paprika, garlic powder, black pepper, honey, hot sauce, vegetable oil', 'fried', 0],
      ['Lemon Herb Chicken', 'Oven-roasted chicken breast with lemon, rosemary and garlic. Light and fresh.', 1650, 'chicken, lemon, rosemary, garlic, olive oil, black pepper, salt', 'grilled, healthy', 0],
      ['Chicken Alfredo', 'Fettuccine in a creamy parmesan sauce with grilled chicken.', 1795, 'chicken, fettuccine pasta, cream, butter, parmesan cheese, garlic, black pepper', '', 0],
    ]],
    ['Seafood', [
      ['Grilled Salmon', 'Atlantic salmon with mango salsa and herb rice.', 2295, 'salmon, mango, red onion, cilantro, lime, rice, olive oil, salt', 'grilled, healthy', 1],
      ['Fish Tacos', 'Three soft tacos with crispy snapper, slaw and chipotle crema.', 1595, 'snapper, corn tortilla, flour, cabbage, chipotle, sour cream, lime, vegetable oil', 'fried, spicy', 0],
    ]],
    ['Beef & Pork', [
      ['Oxtail Stew', 'Fall-off-the-bone oxtail braised with butter beans. Served with rice.', 2195, 'oxtail, butter beans, onion, thyme, allspice, carrot, scallion, rice, browning', '', 1],
      ['Classic Cheeseburger', 'Half-pound beef patty, cheddar, lettuce, tomato, brioche bun, fries.', 1495, 'beef, cheddar cheese, brioche bun, lettuce, tomato, onion, mayonnaise, potato, vegetable oil', '', 0],
      ['BBQ Pork Ribs', 'Half rack, slow-smoked and glazed with our honey barbecue sauce.', 2395, 'pork ribs, barbecue sauce, honey, brown sugar, paprika, garlic', 'grilled', 0],
    ]],
    ['Vegetarian', [
      ['Veggie Rasta Pasta', 'Penne with sweet peppers in a creamy jerk sauce.', 1495, 'penne pasta, bell peppers, cream, parmesan cheese, scotch bonnet pepper, garlic, thyme', 'vegetarian, spicy', 0],
      ['Ital Stew', 'Pumpkin, chickpeas and greens slow-cooked in coconut milk.', 1395, 'pumpkin, chickpeas, callaloo, coconut milk, thyme, garlic, scallion', 'vegan, vegetarian, healthy', 0],
    ]],
    ['Kids', [
      ['Kids Chicken Strips', 'With fries and ketchup.', 850, 'chicken, flour, egg, breadcrumbs, potato, vegetable oil, ketchup', 'kids, fried', 0],
      ['Kids Mac & Cheese', 'Creamy and cheesy, the way they like it.', 750, 'macaroni pasta, cheddar cheese, milk, butter', 'kids, vegetarian', 0],
    ]],
    ['Desserts', [
      ['Rum Cake', 'Moist, rich and soaked in rum syrup.', 850, 'flour, butter, sugar, eggs, rum, vanilla, walnuts', '', 1],
      ['Mango Sorbet', 'Dairy-free and refreshing.', 700, 'mango, sugar, lime, water', 'vegan', 0],
      ['Chocolate Lava Cake', 'Warm centre, with vanilla ice cream.', 950, 'chocolate, butter, eggs, sugar, flour, ice cream, vanilla', '', 0],
    ]],
    ['Drinks', [
      ['Fresh Sorrel', 'Hibiscus, ginger and a hint of spice. Served cold.', 500, 'hibiscus, ginger, sugar, cloves, water', 'vegan', 0],
      ['Mango Smoothie', 'Mango, banana and yogurt.', 650, 'mango, banana, yogurt, honey', 'vegetarian', 0],
      ['Fresh Lemonade', 'Squeezed to order.', 450, 'lemon, sugar, water', 'vegan', 0],
    ]],
  ],
};

/** Create a restaurant with a full menu. Used for the demo and to start a new customer with sample data. */
export async function createRestaurant(env, { slug, name, ownerKey, kitchenKey, sample = DEMO, isDemo = false, timezone = 'America/New_York' }) {
  const db = env.DB;
  const r = await db.prepare(`INSERT INTO restaurants (slug, name, owner_key_hash, kitchen_key_hash, timezone, welcome_line, google_review_url, friend_reward, birthday_gift, is_demo, setup_done, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`).bind(slug, name, await sha256(ownerKey), await sha256(kitchenKey), timezone,
    sample?.welcome_line || '', isDemo ? sample.google_review_url : '', sample?.friend_reward || 'A free main course when your friend comes in', sample?.birthday_gift || 'A free dessert on your birthday', isDemo ? 1 : 0, isDemo ? 1 : 0, nowMs(env)).first();
  if (!sample) return r;
  const stmts = sample.offers.map((o, i) => db.prepare('INSERT INTO offers (restaurant_id, name, sort) VALUES (?, ?, ?)').bind(r.id, o, i));
  if (stmts.length) await db.batch(stmts);
  let si = 0;
  for (const [sname, dishes] of sample.sections) {
    const s = await db.prepare('INSERT INTO sections (restaurant_id, name, sort) VALUES (?, ?, ?) RETURNING id').bind(r.id, sname, si++).first();
    if (dishes.length) await db.batch(dishes.map(([n, desc, price, ing, tags, feat], i) => db.prepare('INSERT INTO dishes (restaurant_id, section_id, name, description, price_cents, ingredients, tags, featured, sort) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(r.id, s.id, n, desc, price, ing, tags, feat, i)));
  }
  return r;
}

export async function seedDemo(env) {
  try {
    return await createRestaurant(env, { slug: 'demo', name: DEMO.name, ownerKey: 'demo-owner', kitchenKey: 'demo-kitchen', isDemo: true });
  } catch {
    return env.DB.prepare('SELECT * FROM restaurants WHERE slug = ?').bind('demo').first(); // made by a request at the same moment
  }
}
