import logging
import os
import sqlite3
import json
from datetime import datetime
from telegram import (
    Update, InlineKeyboardMarkup, InlineKeyboardButton, KeyboardButton, ReplyKeyboardMarkup, ReplyKeyboardRemove
)
from telegram.ext import (
    Application, CommandHandler, MessageHandler, CallbackQueryHandler,
    ConversationHandler, ContextTypes, filters
)

# --- CONFIG ---
TOKEN = os.getenv("BOT_TOKEN")
if not TOKEN:
    raise RuntimeError("Please set the BOT_TOKEN environment variable.")
OWNER_CHAT_IDS = [5397395655, 1672233196]

# --- DB ---
DB_FILE = "data.db"

def init_db():
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    c.execute("""CREATE TABLE IF NOT EXISTS users (
        user_id INTEGER PRIMARY KEY,
        name TEXT,
        username TEXT,
        phone_number TEXT
    )""")
    c.execute("""CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE,
        name TEXT,
        price REAL,
        description TEXT,
        file_id TEXT,
        pre_order INTEGER DEFAULT 0,
        sold_out INTEGER DEFAULT 0,
        trending INTEGER DEFAULT 0
    )""")
    c.execute("""CREATE TABLE IF NOT EXISTS carts (
        user_id INTEGER PRIMARY KEY,
        items TEXT
    )""")
    c.execute("""CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        items TEXT,
        note TEXT,
        phone_number TEXT,
        status TEXT DEFAULT 'pending',
        created_at TEXT
    )""")
    c.execute("""CREATE TABLE IF NOT EXISTS pre_orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        items TEXT,
        note TEXT,
        phone_number TEXT,
        status TEXT DEFAULT 'waiting',
        created_at TEXT
    )""")
    conn.commit()
    conn.close()

def db_query(query, params=(), fetch=None):
    conn = sqlite3.connect(DB_FILE)
    c = conn.cursor()
    c.execute(query, params)
    if fetch == "one":
        row = c.fetchone()
        conn.commit()
        conn.close()
        return row
    if fetch == "all":
        rows = c.fetchall()
        conn.commit()
        conn.close()
        return rows
    conn.commit()
    conn.close()
    return None

# --- Logging ---
logging.basicConfig(format='%(asctime)s - %(name)s - %(levelname)s - %(message)s', level=logging.INFO)
logger = logging.getLogger(__name__)

# --- Helpers ---
def is_owner(user_id: int):
    return user_id in OWNER_CHAT_IDS

def get_user(user_id: int):
    r = db_query("SELECT user_id, name, username, phone_number FROM users WHERE user_id=?", (user_id,), fetch='one')
    if not r:
        return None
    return {'user_id': r[0], 'name': r[1], 'username': r[2], 'phone_number': r[3]}

def upsert_user(user_id:int, name=None, username=None, phone_number=None):
    if get_user(user_id):
        if name is not None:
            db_query("UPDATE users SET name=? WHERE user_id=?", (name, user_id))
        if username is not None:
            db_query("UPDATE users SET username=? WHERE user_id=?", (username, user_id))
        if phone_number is not None:
            db_query("UPDATE users SET phone_number=? WHERE user_id=?", (phone_number, user_id))
    else:
        db_query("INSERT INTO users (user_id, name, username, phone_number) VALUES (?,?,?,?)", (user_id, name, username, phone_number))

def list_products():
    rows = db_query("SELECT id, code, name, price, description, file_id, pre_order, sold_out, trending FROM products ORDER BY id", fetch='all')
    out = []
    for r in rows:
        out.append({'id': r[0], 'code': r[1], 'name': r[2], 'price': r[3], 'description': r[4], 'file_id': r[5], 'pre_order': bool(r[6]), 'sold_out': bool(r[7]), 'trending': bool(r[8])})
    return out

# --- Conversation states ---
GET_NAME, GET_PHONE = range(2)
ADD_NAME, ADD_PRICE, ADD_DESC, ADD_CODE, ADD_IMAGE = range(5)
ORDER_NOTE = range(1)

# --- Start flow (ask name + phone) ---
async def start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user = update.message.from_user
    existing = get_user(user.id)
    if existing and existing.get('name') and existing.get('phone_number'):
        await update.message.reply_text(f"Welcome back, {existing.get('name')}! Use /products to browse.")
        return
    # insert/ensure user row
    upsert_user(user.id, username=user.username)
    await update.message.reply_text("Welcome! First, please enter your name.", reply_markup=ReplyKeyboardRemove())
    return GET_NAME

async def save_name(update: Update, context: ContextTypes.DEFAULT_TYPE):
    name = update.message.text.strip()
    upsert_user(update.message.from_user.id, name=name)
    # ask for phone via contact button
    contact_kb = ReplyKeyboardMarkup([[KeyboardButton('Share My Phone Number', request_contact=True)]], one_time_keyboard=True, resize_keyboard=True)
    await update.message.reply_text("Thanks! Now please share your phone number.", reply_markup=contact_kb)
    return GET_PHONE

async def save_phone(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if update.message.contact:
        phone = update.message.contact.phone_number
    else:
        phone = update.message.text.strip()
    if not phone:
        await update.message.reply_text("Invalid phone. Please use the contact button or type your number.")
        return GET_PHONE
    upsert_user(update.message.from_user.id, phone_number=phone)
    await update.message.reply_text("You're all set — use /products to browse items.", reply_markup=ReplyKeyboardRemove())
    return ConversationHandler.END

async def cancel_start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    await update.message.reply_text("Setup cancelled.", reply_markup=ReplyKeyboardRemove())
    return ConversationHandler.END

# --- Admin: add product (supports photo upload or skip) ---
async def addproduct_start(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_owner(update.message.from_user.id):
        await update.message.reply_text('Unauthorized.')
        return ConversationHandler.END
    await update.message.reply_text('Enter product name:')
    return ADD_NAME

async def addproduct_name(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data['new_product'] = {}
    context.user_data['new_product']['name'] = update.message.text.strip()
    await update.message.reply_text('Enter price (e.g., 12.50):')
    return ADD_PRICE

async def addproduct_price(update: Update, context: ContextTypes.DEFAULT_TYPE):
    try:
        price = float(update.message.text.strip())
    except ValueError:
        await update.message.reply_text('Invalid number. Enter price:')
        return ADD_PRICE
    context.user_data['new_product']['price'] = price
    await update.message.reply_text('Enter description:')
    return ADD_DESC

async def addproduct_desc(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data['new_product']['description'] = update.message.text.strip()
    await update.message.reply_text('Enter unique product code (e.g., A1):')
    return ADD_CODE

async def addproduct_code(update: Update, context: ContextTypes.DEFAULT_TYPE):
    code = update.message.text.strip().upper()
    context.user_data['new_product']['code'] = code
    await update.message.reply_text('Send a photo for this product, or type a public image URL, or type SKIP to finish without image.')
    return ADD_IMAGE

async def addproduct_image(update: Update, context: ContextTypes.DEFAULT_TYPE):
    new = context.user_data.get('new_product', {})
    file_id = None
    if update.message.photo:
        # take highest quality photo
        file_id = update.message.photo[-1].file_id
    else:
        txt = update.message.text.strip()
        if txt.upper() != 'SKIP':
            # treat as URL - but we will store URL in file_id column (works for send_photo)
            file_id = txt
    # insert product
    db_query('INSERT OR REPLACE INTO products (code, name, price, description, file_id) VALUES (?,?,?,?,?)', (new.get('code'), new.get('name'), new.get('price'), new.get('description'), file_id))
    await update.message.reply_text(f"✅ Product '{new.get('name')}' added.")
    context.user_data.pop('new_product', None)
    return ConversationHandler.END

async def addproduct_cancel(update: Update, context: ContextTypes.DEFAULT_TYPE):
    context.user_data.pop('new_product', None)
    await update.message.reply_text('Add product cancelled.')
    return ConversationHandler.END

# --- View products (for users and admins) ---
async def products_command(update: Update, context: ContextTypes.DEFAULT_TYPE):
    rows = list_products()
    if not rows:
        await update.message.reply_text('No products available.')
        return
    for p in rows:
        text = f"*{p['name']}* ({p['code']})\n💲 {p['price']:.2f}\n{p['description']}"
        if is_owner(update.message.from_user.id):
            buttons = [[InlineKeyboardButton('✏️ Edit', callback_data=f'edit:{p['id']}'), InlineKeyboardButton('🗑️ Delete', callback_data=f'del:{p['id']}')],
                       [InlineKeyboardButton('Add to Cart', callback_data=f'add:{p['id']}')]]
        else:
            buttons = [[InlineKeyboardButton('Add to Cart', callback_data=f'add:{p['id']}')]]
        if p.get('file_id'):
            try:
                await update.message.reply_photo(photo=p['file_id'], caption=text, parse_mode='Markdown', reply_markup=InlineKeyboardMarkup(buttons))
            except Exception:
                await update.message.reply_text(text, parse_mode='Markdown', reply_markup=InlineKeyboardMarkup(buttons))
        else:
            await update.message.reply_text(text, parse_mode='Markdown', reply_markup=InlineKeyboardMarkup(buttons))

# --- Inline callback handler: add to cart, edit, delete, checkout, remove ---
async def callback_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    data = query.data
    user_id = query.from_user.id

    if data.startswith('add:'):
        pid = int(data.split(':',1)[1])
        # add to cart (append)
        cart = db_query('SELECT items FROM carts WHERE user_id=?', (user_id,), fetch='one')
        items = []
        if cart and cart[0]:
            try:
                items = json.loads(cart[0])
            except Exception:
                items = []
        # append product id
        items.append(pid)
        db_query('INSERT OR REPLACE INTO carts (user_id, items) VALUES (?,?)', (user_id, json.dumps(items)))
        await query.edit_message_reply_markup(reply_markup=None)
        await query.message.reply_text('Added to cart. Use /cart to view your cart.')
        return

    if data.startswith('del:'):
        pid = int(data.split(':',1)[1])
        if not is_owner(user_id):
            await query.answer('Unauthorized', show_alert=True)
            return
        db_query('DELETE FROM products WHERE id=?', (pid,))
        try:
            if query.message.photo:
                await query.edit_message_caption(caption='❌ Deleted', reply_markup=None)
            else:
                await query.edit_message_text('❌ Deleted', reply_markup=None)
        except Exception:
            pass
        return

    if data.startswith('edit:'):
        pid = int(data.split(':',1)[1])
        if not is_owner(user_id):
            await query.answer('Unauthorized', show_alert=True)
            return
        # set edit id in user_data and prompt
        context.user_data['edit_id'] = pid
        await query.message.reply_text('You are editing the product. Send one-line updates as: \nname New name\nprice 9.99\ndesc New description\nimage (send photo to apply)')
        return

    if data == 'checkout':
        # start order flow: ask for note then confirm
        cart = db_query('SELECT items FROM carts WHERE user_id=?', (user_id,), fetch='one')
        if not cart or not cart[0]:
            await query.answer('Your cart is empty.', show_alert=True)
            return
        context.user_data['ordering'] = True
        await query.message.reply_text('Please add a small note for your order (or type SKIP).')
        return

    if data.startswith('remove:'):
        # remove single instance of product from cart
        pid = int(data.split(':',1)[1])
        cart = db_query('SELECT items FROM carts WHERE user_id=?', (user_id,), fetch='one')
        if not cart or not cart[0]:
            await query.answer('Cart empty.', show_alert=True)
            return
        items = json.loads(cart[0])
        try:
            items.remove(pid)
        except ValueError:
            pass
        db_query('INSERT OR REPLACE INTO carts (user_id, items) VALUES (?,?)', (user_id, json.dumps(items)))
        await query.answer('Removed.')
        return

# --- Cart and ordering ---
async def cart_command(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.message.from_user.id
    cart = db_query('SELECT items FROM carts WHERE user_id=?', (user_id,), fetch='one')
    items = []
    if cart and cart[0]:
        try:
            items = json.loads(cart[0])
        except Exception:
            items = []
    if not items:
        await update.message.reply_text('Your cart is empty.')
        return
    # build summary with remove buttons
    text = '🛒 *Your Cart*\n\n'
    buttons = []
    total = 0.0
    for pid in items:
        prod = db_query('SELECT id, name, price FROM products WHERE id=?', (pid,), fetch='one')
        if not prod:
            continue
        text += f"- {prod[1]} (${prod[2]:.2f})\n"
        total += prod[2]
        buttons.append([InlineKeyboardButton(f"Remove {prod[1]}", callback_data=f"remove:{prod[0]}")])
    buttons.append([InlineKeyboardButton('✅ Checkout', callback_data='checkout')])
    text += f"\n*Total:* ${total:.2f}"
    await update.message.reply_text(text, parse_mode='Markdown', reply_markup=InlineKeyboardMarkup(buttons))

async def order_note_handler(update: Update, context: ContextTypes.DEFAULT_TYPE):
    user_id = update.message.from_user.id
    if not context.user_data.get('ordering'):
        return
    note = update.message.text.strip()
    if note.upper() == 'SKIP':
        note = ''
    # create order from cart
    cart = db_query('SELECT items FROM carts WHERE user_id=?', (user_id,), fetch='one')
    items = []
    if cart and cart[0]:
        items = json.loads(cart[0])
    if not items:
        await update.message.reply_text('Your cart is empty.')
        context.user_data.pop('ordering', None)
        return
    user = get_user(user_id) or {}
    phone = user.get('phone_number')
    created_at = datetime.utcnow().isoformat()
    db_query('INSERT INTO orders (user_id, items, note, phone_number, created_at) VALUES (?,?,?,?,?)', (user_id, json.dumps(items), note, phone, created_at))
    # clear cart
    db_query('DELETE FROM carts WHERE user_id=?', (user_id,))
    # notify owners
    order_row = db_query('SELECT last_insert_rowid()', fetch='one')
    order_id = order_row[0] if order_row else None
    # build message
    items_text = ''
    total = 0.0
    for pid in items:
        prod = db_query('SELECT name, price FROM products WHERE id=?', (pid,), fetch='one')
        if prod:
            items_text += f"- {prod[0]} (${prod[1]:.2f})\n"
            total += prod[1]
    owner_msg = f"🎉 *NEW ORDER*\n\n*Order ID:* #{order_id}\n*Customer:* {user.get('name','N/A')}\n*Phone:* {phone or 'Not provided'}\n*Items:*\n{items_text}\n*Total:* ${total:.2f}\n*Note:* {note}"
    for oid in OWNER_CHAT_IDS:
        try:
            await context.bot.send_message(chat_id=oid, text=owner_msg, parse_mode='Markdown')
        except Exception as e:
            logger.error(f"Failed to notify owner {oid}: {e}")
    await update.message.reply_text(f"Order placed! Your order ID is #{order_id}. Thank you!")
    context.user_data.pop('ordering', None)

# --- Owner: view pending orders ---
async def pending_orders_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not is_owner(update.message.from_user.id):
        await update.message.reply_text('Unauthorized.')
        return
    rows = db_query("SELECT id, user_id, items, note, phone_number, created_at FROM orders WHERE status='pending' ORDER BY created_at", fetch='all')
    if not rows:
        await update.message.reply_text('No pending orders.')
        return
    for r in rows:
        oid, uid, items_json, note, phone, created_at = r
        items = json.loads(items_json) if items_json else []
        items_text = ''
        total = 0.0
        for pid in items:
            prod = db_query('SELECT name, price FROM products WHERE id=?', (pid,), fetch='one')
            if prod:
                items_text += f"- {prod[0]} (${prod[1]:.2f})\n"
                total += prod[1]
        text = f"*Order #{oid}*\nCustomer ID: {uid}\nPhone: {phone}\nItems:\n{items_text}\nTotal: ${total:.2f}\nNote: {note}"
        buttons = [[InlineKeyboardButton('✅ Complete', callback_data=f'complete:{oid}'), InlineKeyboardButton('❌ Cancel', callback_data=f'cancel:{oid}')]]
        await update.message.reply_text(text, parse_mode='Markdown', reply_markup=InlineKeyboardMarkup(buttons))

async def owner_action_callback(update: Update, context: ContextTypes.DEFAULT_TYPE):
    query = update.callback_query
    await query.answer()
    data = query.data
    if data.startswith('complete:') or data.startswith('cancel:'):
        if not is_owner(query.from_user.id):
            await query.answer('Unauthorized', show_alert=True)
            return
        action, oid = data.split(':',1)
        oid = int(oid)
        if action == 'complete':
            db_query('UPDATE orders SET status=? WHERE id=?', ('completed', oid))
            await query.edit_message_text(f'Order #{oid} marked completed.')
            # notify customer
            row = db_query('SELECT user_id FROM orders WHERE id=?', (oid,), fetch='one')
            if row:
                try:
                    uid = row[0]
                    user = get_user(uid) or {}
                    await context.bot.send_message(chat_id=uid, text=f'✅ Your order #{oid} has been completed. Thank you!')
                except Exception:
                    pass
        else:
            db_query('UPDATE orders SET status=? WHERE id=?', ('canceled', oid))
            await query.edit_message_text(f'Order #{oid} marked canceled.')
            row = db_query('SELECT user_id FROM orders WHERE id=?', (oid,), fetch='one')
            if row:
                try:
                    uid = row[0]
                    await context.bot.send_message(chat_id=uid, text=f'❌ Your order #{oid} has been canceled.')
                except Exception:
                    pass

# --- Edit product via message (owner) ---
async def handle_text_for_edit(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if 'edit_id' not in context.user_data:
        # also route ordering note
        await order_note_handler(update, context)
        return
    if not is_owner(update.message.from_user.id):
        return
    text = update.message.text.strip()
    parts = text.split(' ',1)
    if len(parts) != 2:
        await update.message.reply_text('Format: field value (e.g., price 9.99)')
        return
    field, value = parts
    field = field.lower()
    mapping = {'name':'name','price':'price','desc':'description','image':'file_id','code':'code'}
    if field not in mapping:
        await update.message.reply_text('Allowed fields: name, price, desc, image (send photo to change image), code')
        return
    col = mapping[field]
    if col == 'price':
        try:
            v = float(value)
        except ValueError:
            await update.message.reply_text('Invalid price.')
            return
        db_query(f'UPDATE products SET {col}=? WHERE id=?', (v, context.user_data['edit_id']))
    else:
        db_query(f'UPDATE products SET {col}=? WHERE id=?', (value, context.user_data['edit_id']))
    await update.message.reply_text('✅ Product updated.')
    context.user_data.pop('edit_id', None)

async def handle_photo_for_edit(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if 'edit_id' not in context.user_data:
        return
    if not is_owner(update.message.from_user.id):
        return
    # get highest quality file_id
    file_id = update.message.photo[-1].file_id
    db_query('UPDATE products SET file_id=? WHERE id=?', (file_id, context.user_data['edit_id']))
    await update.message.reply_text('✅ Product image updated.')
    context.user_data.pop('edit_id', None)

# --- Commands: orders for users ---
async def my_orders(update: Update, context: ContextTypes.DEFAULT_TYPE):
    uid = update.message.from_user.id
    rows = db_query('SELECT id, items, status, created_at FROM orders WHERE user_id=? ORDER BY created_at DESC', (uid,), fetch='all')
    if not rows:
        await update.message.reply_text('You have no orders yet.')
        return
    for r in rows:
        oid, items_json, status, created_at = r
        items = json.loads(items_json) if items_json else []
        items_text = ''
        total = 0.0
        for pid in items:
            prod = db_query('SELECT name, price FROM products WHERE id=?', (pid,), fetch='one')
            if prod:
                items_text += f"- {prod[0]} (${prod[1]:.2f})\n"
                total += prod[1]
        await update.message.reply_text(f"*Order #{oid}*\nStatus: {status}\nItems:\n{items_text}\nTotal: ${total:.2f}\nPlaced: {created_at}", parse_mode='Markdown')

# --- Setup and handlers registration ---
def main():
    init_db()
    app = Application.builder().token(TOKEN).build()

    # start flow
    start_conv = ConversationHandler(
        entry_points=[CommandHandler('start', start)],
        states={
            GET_NAME: [MessageHandler(filters.TEXT & ~filters.COMMAND, save_name)],
            GET_PHONE: [MessageHandler(filters.CONTACT | (filters.TEXT & ~filters.COMMAND), save_phone)]
        },
        fallbacks=[CommandHandler('cancel', cancel_start)]
    )

    # add product conv
    add_conv = ConversationHandler(
        entry_points=[CommandHandler('addproduct', addproduct_start)],
        states={
            ADD_NAME: [MessageHandler(filters.TEXT & ~filters.COMMAND, addproduct_name)],
            ADD_PRICE: [MessageHandler(filters.TEXT & ~filters.COMMAND, addproduct_price)],
            ADD_DESC: [MessageHandler(filters.TEXT & ~filters.COMMAND, addproduct_desc)],
            ADD_CODE: [MessageHandler(filters.TEXT & ~filters.COMMAND, addproduct_code)],
            ADD_IMAGE: [
                MessageHandler(filters.PHOTO, addproduct_image),
                MessageHandler(filters.TEXT & ~filters.COMMAND, addproduct_image)
            ]
        },
        fallbacks=[CommandHandler('cancel', addproduct_cancel)]
    )

    app.add_handler(start_conv)
    app.add_handler(add_conv)

    app.add_handler(CommandHandler('products', products_command))
    app.add_handler(CommandHandler('viewproducts', products_command))  # owner can use same
    app.add_handler(CommandHandler('cart', cart_command))
    app.add_handler(CommandHandler('order', cart_command))  # guide users to /cart then checkout
    app.add_handler(CommandHandler('pendingorders', pending_orders_cmd))
    app.add_handler(CommandHandler('myorders', my_orders))

    app.add_handler(CallbackQueryHandler(callback_handler, pattern='^(add:|del:|edit:|checkout|remove:)'))
    app.add_handler(CallbackQueryHandler(owner_action_callback, pattern='^(complete:|cancel:)'))

    # message handlers for edits, order notes, and photo edits
    app.add_handler(MessageHandler(filters.PHOTO, handle_photo_for_edit))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, handle_text_for_edit))

    logger.info('Bot started.')
    app.run_polling()

if __name__ == '__main__':
    main()
