const dbSetup = require('./setup');
const { app, request, authHeader, setupCollege, createCategoryDirect, createFoodDirect } = require('./helpers');

beforeAll(() => dbSetup.connect());
afterEach(() => dbSetup.clearDatabase());
afterAll(() => dbSetup.closeDatabase());

const A = (u) => authHeader(u.token);

async function makeCategory(u, name = 'Snacks') {
  const res = await request(app).post('/api/categories').set(A(u)).send({ name });
  return res.body.category;
}

describe('Categories', () => {
  test('canteen can create, list, rename and delete an empty category; student can only list', async () => {
    const { users } = await setupCollege();
    const created = await request(app).post('/api/categories').set(A(users.canteen)).send({ name: 'Beverages', sortOrder: 2 });
    expect(created.status).toBe(201);
    expect(created.body.category.name).toBe('Beverages');
    expect(created.body.category.nameKey).toBeUndefined();

    const studentCreate = await request(app).post('/api/categories').set(A(users.student)).send({ name: 'X' });
    expect(studentCreate.status).toBe(403);

    const list = await request(app).get('/api/categories').set(A(users.student));
    expect(list.status).toBe(200);
    expect(list.body.categories.length).toBe(1);

    const renamed = await request(app).put(`/api/categories/${created.body.category._id}`).set(A(users.admin)).send({ name: 'Drinks' });
    expect(renamed.body.category.name).toBe('Drinks');

    const del = await request(app).delete(`/api/categories/${created.body.category._id}`).set(A(users.canteen));
    expect(del.status).toBe(200);
  });

  test('duplicate category name (case-insensitive) in the same college -> 409, but allowed in another college', async () => {
    const a = await setupCollege();
    const b = await setupCollege();
    await request(app).post('/api/categories').set(A(a.users.canteen)).send({ name: 'Snacks' });
    const dup = await request(app).post('/api/categories').set(A(a.users.canteen)).send({ name: 'SNACKS' });
    expect(dup.status).toBe(409);
    const otherCollege = await request(app).post('/api/categories').set(A(b.users.canteen)).send({ name: 'Snacks' });
    expect(otherCollege.status).toBe(201);
  });

  test('cannot delete a category that still has foods (409)', async () => {
    const { users } = await setupCollege();
    const cat = await makeCategory(users.canteen);
    await request(app).post('/api/foods').set(A(users.canteen)).send({ name: 'Samosa', price: 20, categoryId: cat._id });
    const del = await request(app).delete(`/api/categories/${cat._id}`).set(A(users.canteen));
    expect(del.status).toBe(409);
  });
});

describe('Food management', () => {
  test('canteen creates a food; price is returned in rupees; student cannot create', async () => {
    const { users } = await setupCollege();
    const cat = await makeCategory(users.canteen);

    const res = await request(app).post('/api/foods').set(A(users.canteen)).send({
      name: 'Veg Sandwich',
      description: 'Grilled',
      price: '49.50',
      image: 'https://cdn.example.com/sandwich.jpg',
      categoryId: cat._id,
    });
    expect(res.status).toBe(201);
    expect(res.body.food.price).toBe(49.5);
    expect(res.body.food.pricePaise).toBeUndefined();
    expect(res.body.food.isAvailable).toBe(true);
    expect(res.body.food.category.name).toBe('Snacks');

    const forbidden = await request(app).post('/api/foods').set(A(users.student)).send({ name: 'X', price: 10, categoryId: cat._id });
    expect(forbidden.status).toBe(403);
    const forbiddenDelivery = await request(app).post('/api/foods').set(A(users.delivery)).send({ name: 'X', price: 10, categoryId: cat._id });
    expect(forbiddenDelivery.status).toBe(403);
  });

  test('admin can also manage food', async () => {
    const { users } = await setupCollege();
    const cat = await makeCategory(users.admin);
    const res = await request(app).post('/api/foods').set(A(users.admin)).send({ name: 'Tea', price: 10, categoryId: cat._id });
    expect(res.status).toBe(201);
  });

  test('rejects invalid prices, names, categories and image refs (400 with field details)', async () => {
    const { users } = await setupCollege();
    const cat = await makeCategory(users.canteen);
    const bads = [
      { name: 'A', price: -5, categoryId: cat._id },
      { name: 'A', price: 0, categoryId: cat._id },
      { name: 'A', price: 'free', categoryId: cat._id },
      { name: 'A', price: 10.999, categoryId: cat._id },
      { name: 'A', price: 99999999, categoryId: cat._id },
      { name: 'A', categoryId: cat._id },
      { price: 10, categoryId: cat._id },
      { name: '   ', price: 10, categoryId: cat._id },
      { name: 'A', price: 10 },
      { name: 'A', price: 10, categoryId: 'not-an-id' },
      { name: 'A', price: 10, categoryId: '64b7f0a2c1d4e5f6a7b8c9d0' }, // well-formed but does not exist
      { name: 'A', price: 10, categoryId: cat._id, image: 'javascript:alert(1)' },
      { name: { $ne: null }, price: 10, categoryId: cat._id },
    ];
    for (const body of bads) {
      const res = await request(app).post('/api/foods').set(A(users.canteen)).send(body);
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    }
    const detail = await request(app).post('/api/foods').set(A(users.canteen)).send({ name: 'A', price: -5, categoryId: cat._id });
    expect(detail.body.details[0].field).toBe('price');
  });

  test('duplicate food name in same college -> 409', async () => {
    const { users } = await setupCollege();
    const cat = await makeCategory(users.canteen);
    await request(app).post('/api/foods').set(A(users.canteen)).send({ name: 'Pizza', price: 100, categoryId: cat._id });
    const dup = await request(app).post('/api/foods').set(A(users.canteen)).send({ name: 'pizza', price: 90, categoryId: cat._id });
    expect(dup.status).toBe(409);
  });

  test('update (partial), availability toggle and delete', async () => {
    const { users } = await setupCollege();
    const cat = await makeCategory(users.canteen);
    const created = await request(app).post('/api/foods').set(A(users.canteen)).send({ name: 'Pizza', price: 100, categoryId: cat._id });
    const id = created.body.food._id;

    const upd = await request(app).put(`/api/foods/${id}`).set(A(users.canteen)).send({ price: 120.5, description: 'Cheesy' });
    expect(upd.status).toBe(200);
    expect(upd.body.food.price).toBe(120.5);
    expect(upd.body.food.name).toBe('Pizza');

    const stockAndPrep = await request(app).put(`/api/foods/${id}`).set(A(users.canteen)).send({ isLowStock: true, prepTimeMinutes: 25 });
    expect(stockAndPrep.status).toBe(200);
    expect(stockAndPrep.body.food.isLowStock).toBe(true);
    expect(stockAndPrep.body.food.prepTimeMinutes).toBe(25);
    expect((await request(app).put(`/api/foods/${id}`).set(A(users.canteen)).send({ prepTimeMinutes: 0 })).status).toBe(400);

    const empty = await request(app).put(`/api/foods/${id}`).set(A(users.canteen)).send({});
    expect(empty.status).toBe(400);

    const off = await request(app).patch(`/api/foods/${id}/availability`).set(A(users.canteen)).send({ isAvailable: false });
    expect(off.status).toBe(200);
    expect(off.body.food.isAvailable).toBe(false);

    const badToggle = await request(app).patch(`/api/foods/${id}/availability`).set(A(users.canteen)).send({ isAvailable: 'maybe' });
    expect(badToggle.status).toBe(400);

    const studentToggle = await request(app).patch(`/api/foods/${id}/availability`).set(A(users.student)).send({ isAvailable: true });
    expect(studentToggle.status).toBe(403);

    const del = await request(app).delete(`/api/foods/${id}`).set(A(users.canteen));
    expect(del.status).toBe(200);
    const gone = await request(app).get(`/api/foods/${id}`).set(A(users.canteen));
    expect(gone.status).toBe(404);
  });

  test('malformed id -> 400, unknown id -> 404', async () => {
    const { users } = await setupCollege();
    expect((await request(app).get('/api/foods/not-an-id').set(A(users.canteen))).status).toBe(400);
    expect((await request(app).get('/api/foods/64b7f0a2c1d4e5f6a7b8c9d0').set(A(users.canteen))).status).toBe(404);
  });
});

describe('Menu listing: search, category filter, availability, pagination', () => {
  async function seedMenu() {
    const ctx = await setupCollege();
    const snacks = await createCategoryDirect(ctx.college, 'Snacks');
    const drinks = await createCategoryDirect(ctx.college, 'Drinks');
    await createFoodDirect(ctx.college, snacks, { name: 'Veg Pizza', price: 100 });
    await createFoodDirect(ctx.college, snacks, { name: 'Cheese Pizza', price: 150 });
    await createFoodDirect(ctx.college, snacks, { name: 'Samosa', price: 20 });
    await createFoodDirect(ctx.college, drinks, { name: 'Tea', price: 10 });
    await createFoodDirect(ctx.college, drinks, { name: 'Cold Coffee', price: 60, isAvailable: false });
    return { ...ctx, snacks, drinks };
  }

  test('students can see sold-out items; availability filters remain staff-only', async () => {
    const { users } = await seedMenu();
    const student = await request(app).get('/api/foods').set(A(users.student));
    expect(student.body.pagination.total).toBe(5);
    expect(student.body.foods.map((f) => f.name)).toContain('Cold Coffee');

    const canteen = await request(app).get('/api/foods').set(A(users.canteen));
    expect(canteen.body.pagination.total).toBe(5);

    const onlyOff = await request(app).get('/api/foods?available=false').set(A(users.canteen));
    expect(onlyOff.body.foods.map((f) => f.name)).toEqual(['Cold Coffee']);

    // a student cannot override the availability rule
    const sneaky = await request(app).get('/api/foods?available=false').set(A(users.student));
    expect(sneaky.body.foods.length).toBe(5);
  });

  test('search is case-insensitive, matches name, and treats regex characters literally', async () => {
    const { users } = await seedMenu();
    const res = await request(app).get('/api/foods?search=pizza').set(A(users.student));
    expect(res.body.foods.map((f) => f.name).sort()).toEqual(['Cheese Pizza', 'Veg Pizza']);

    const regexy = await request(app).get('/api/foods?search=' + encodeURIComponent('.*')).set(A(users.student));
    expect(regexy.status).toBe(200);
    expect(regexy.body.foods.length).toBe(0);
  });

  test('category filter', async () => {
    const { users, drinks } = await seedMenu();
    const res = await request(app).get(`/api/foods?categoryId=${drinks._id}`).set(A(users.student));
    expect(res.body.foods.map((f) => f.name).sort()).toEqual(['Cold Coffee', 'Tea']);
    const bad = await request(app).get('/api/foods?categoryId=xyz').set(A(users.student));
    expect(bad.status).toBe(400);
  });

  test('pagination and sorting', async () => {
    const { users } = await seedMenu();
    const p1 = await request(app).get('/api/foods?limit=2&page=1&sort=price_asc').set(A(users.canteen));
    expect(p1.body.foods.map((f) => f.price)).toEqual([10, 20]);
    expect(p1.body.pagination).toEqual({ page: 1, limit: 2, total: 5, totalPages: 3 });
    const p3 = await request(app).get('/api/foods?limit=2&page=3&sort=price_asc').set(A(users.canteen));
    expect(p3.body.foods.map((f) => f.price)).toEqual([150]);

    expect((await request(app).get('/api/foods?limit=500').set(A(users.canteen))).status).toBe(400);
    expect((await request(app).get('/api/foods?page=0').set(A(users.canteen))).status).toBe(400);
    expect((await request(app).get('/api/foods?sort=hax').set(A(users.canteen))).status).toBe(400);
  });

  test('a student can see an unavailable item by id but cannot order it', async () => {
    const { users, drinks, college } = await seedMenu();
    const coffee = await createFoodDirect(college, drinks, { name: 'Espresso', price: 40, isAvailable: false });
    const student = await request(app).get(`/api/foods/${coffee._id}`).set(A(users.student));
    expect(student.status).toBe(200);
    expect(student.body.food.isAvailable).toBe(false);
    expect((await request(app).get(`/api/foods/${coffee._id}`).set(A(users.canteen))).status).toBe(200);
    const order = await request(app).post('/api/orders').set(A(users.student)).set('Idempotency-Key', 'sold-out-food-order-key').send({
      items: [{ foodId: String(coffee._id), quantity: 1 }],
      location: { name: 'Lab 1' },
    });
    expect(order.status).toBe(409);
  });

  test('unauthenticated -> 401', async () => {
    expect((await request(app).get('/api/foods')).status).toBe(401);
  });
});
