import express from "express"
import dotenv from "dotenv"
import fetch from "node-fetch"
import { createClient } from "@supabase/supabase-js"

dotenv.config()

const app = express()
app.use(express.json())

// --- Configuration ---
const PORT = process.env.PORT || 3000
const BOT_TOKEN = process.env.BOT_TOKEN || "YOUR_TELEGRAM_BOT_TOKEN"
const OWNER_CHAT_IDS = [952451803,5397395655,1672233196] // Hardcoded owner IDs
const TELEGRAM_API = `https://api.telegram.org/bot${BOT_TOKEN}`

// --- Supabase Client Initialization ---
const SUPABASE_URL = process.env.SUPABASE_URL
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error("Missing SUPABASE_URL or SUPABASE_ANON_KEY in environment variables.")
  process.exit(1)
}

const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY)

const userStates = {}
const userContext = {}

const ORDER_ID_COUNTER = 1
const PRE_ORDER_ID_COUNTER = 1

// --- Telegram API Helper Functions ---
const apiRequest = async (method, body) => {
  try {
    const response = await fetch(`${TELEGRAM_API}/${method}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    })
    const data = await response.json()
    if (!data.ok) {
      console.error(`Telegram API Error: ${data.description}`)
    }
    return data
  } catch (error) {
    console.error("Failed to send API request to Telegram:", error)
    return null
  }
}

const sendMessage = (chat_id, text, reply_markup = {}, parse_mode = "Markdown") => {
  return apiRequest("sendMessage", {
    chat_id,
    text,
    reply_markup,
    parse_mode,
  })
}

const editMessageText = (chat_id, message_id, text, reply_markup = {}, parse_mode = "Markdown") => {
  return apiRequest("editMessageText", {
    chat_id,
    message_id,
    text,
    reply_markup,
    parse_mode,
  })
}

const answerCallbackQuery = (callback_query_id, text = "") => {
  return apiRequest("answerCallbackQuery", {
    callback_query_id,
    text,
  })
}

const truncateId = (uuid) => {
  return uuid ? uuid.substring(0, 8) : "N/A"
}

// --- Keyboard Markups ---
const main_menu_keyboard_customer = {
  keyboard: [["🛍️ Browse Items"], ["📝 Show Pending Orders"], ["🙋‍♂️ Customer Service"]],
  resize_keyboard: true,
}

const main_menu_keyboard_owner = {
  keyboard: [
    ["📝 Show Pending Orders", "📋 Manage Items"],
    ["✅ Show Completed Orders", "❌ Show Canceled Orders"],
    ["📦 Manage Pre-orders"],
  ],
  resize_keyboard: true,
}

const browse_items_keyboard = {
  keyboard: [["🆕 Pre-order"], ["🛒 All Items"], ["🔎 Search"], ["🔙 Back to Main Menu"]],
  resize_keyboard: true,
}

const note_keyboard = {
  keyboard: [["✅ Done", "🚫 Nothing to Add"]],
  resize_keyboard: true,
}

const phone_number_keyboard = {
  keyboard: [
    [
      {
        text: "Share My Phone Number",
        request_contact: true,
      },
    ],
  ],
  resize_keyboard: true,
  one_time_keyboard: true,
}

const manage_items_keyboard = {
  keyboard: [["➕ Add New Item"], ["📝 Edit/Remove Item", "🏷️ Manage Flags"], ["🔙 Back to Main Menu"]],
  resize_keyboard: true,
}

const manage_pre_orders_keyboard = {
  keyboard: [["🔙 Back to Main Menu"]],
  resize_keyboard: true,
}

// --- State Definitions ---
const STATES = {
  GET_NAME: "GET_NAME",
  GET_PHONE_NUMBER: "GET_PHONE_NUMBER",
  MAIN_MENU: "MAIN_MENU",
  BROWSE_ITEMS: "BROWSE_ITEMS",
  SEARCH_ITEM: "SEARCH_ITEM",
  NEW_ORDER: "NEW_ORDER",
  GET_NOTE: "GET_NOTE",
  CONFIRM_ORDER: "CONFIRM_ORDER",
  CUSTOMER_SERVICE: "CUSTOMER_SERVICE",
  MANAGE_ITEMS: "MANAGE_ITEMS",
  ADD_ITEM_NAME: "ADD_ITEM_NAME",
  ADD_ITEM_PRICE: "ADD_ITEM_PRICE",
  EDIT_ITEM: "EDIT_ITEM",
  EDIT_ITEM_PRICE: "EDIT_ITEM_PRICE",
  MANAGE_ITEM_FLAGS: "MANAGE_ITEM_FLAGS",
  MANAGE_PRE_ORDERS: "MANAGE_PRE_ORDERS",
}

// --- Supabase DB Accessors ---

const getProfile = async (chatId) => {
  const { data, error } = await supabase.from("profiles").select("*").eq("chat_id", chatId).single()
  if (error && error.code !== "PGRST116") {
    // PGRST116 is "No rows found"
    console.error("Error fetching profile:", error)
  }
  return data
}

const saveProfile = async (chatId, name, username, phoneNumber) => {
  const { data, error } = await supabase
    .from("profiles")
    .upsert(
      {
        chat_id: chatId,
        name: name,
        username: username,
        phone_number: phoneNumber,
      },
      { onConflict: "chat_id" },
    )
    .select()
  if (error) {
    console.error("Error saving profile:", error)
    return null
  }
  return data?.[0]
}

// --- Bot Logic Handlers ---

// Handle /start command and initial setup
const handleStart = async (chatId, from) => {
  userStates[chatId] = null // Reset state
  const profile = await getProfile(chatId)

  if (OWNER_CHAT_IDS.includes(chatId)) {
    await sendMessage(chatId, "Greetings my Liege! What would you like to do?", main_menu_keyboard_owner)
    userStates[chatId] = STATES.MAIN_MENU
  } else {
    if (profile) {
      userContext[chatId].profile = profile // Store profile in context
      await sendMessage(
        chatId,
        `Welcome back, ${profile.name}! What would you like to do?`,
        main_menu_keyboard_customer,
      )
      userStates[chatId] = STATES.MAIN_MENU
    } else {
      userContext[chatId].profile = { chat_id: chatId, username: from.username }
      await sendMessage(chatId, `Welcome back, ${profile.name}! What would you like to do?`)
      userStates[chatId] = STATES.GET_NAME
    }
  }
}

const goBackToMainMenu = async (chatId) => {
  const keyboard = OWNER_CHAT_IDS.includes(chatId) ? main_menu_keyboard_owner : main_menu_keyboard_customer
  await sendMessage(chatId, "Returning to the main menu.", keyboard)
  if (userContext[chatId]) {
    delete userContext[chatId].current_order // Clear temporary order data
    delete userContext[chatId].current_items
    delete userContext[chatId].selectedItemCode
    delete userContext[chatId].flagItemCode
  }
  userStates[chatId] = STATES.MAIN_MENU
}

// Function to get product list keyboard (uses name and id)
const getProductListKeyboard = (products, doneText = "✅ Done") => {
  const keyboard = []
  for (const product of products) {
    let status = ""
    if (product.sold_out && !product.pre_order) continue // Skip sold out items that aren't pre-orders

    if (product.sold_out) status = " (Sold Out)"
    if (product.pre_order) status = " (Pre-order)"
    if (product.trending) status += " 🔥"

    const price = typeof product.price === "number" ? product.price.toFixed(2) : "N/A"
    keyboard.push([`${truncateId(product.id)} - ${product.name} ($${price})${status}`])
  }
  keyboard.push([doneText, "🔙 Back to Main Menu"])
  return {
    keyboard,
    resize_keyboard: true,
  }
}

// --- Helper functions for item management ---
const fetchAllProducts = async () => {
  const { data, error } = await supabase.from("products").select("*").order("name", { ascending: true })
  if (error) {
    console.error("Error fetching products:", error)
    return []
  }
  return data
}

const showItemsToEdit = async (chatId) => {
  const products = await fetchAllProducts()
  if (products.length === 0) {
    await sendMessage(chatId, "There are no items to edit. Please add some first.", manage_items_keyboard)
    userStates[chatId] = STATES.MANAGE_ITEMS
    return
  }
  const idMapping = {}
  const keyboard = products.map((data) => {
    const shortId = truncateId(data.id)
    idMapping[shortId] = data.id
    return [`✏️ ${shortId} - ${data.name}`]
  })
  keyboard.push(["🔙 Back to Item Management"])

  userContext[chatId].productIdMapping = idMapping

  await sendMessage(chatId, "Select an item to edit or remove:", {
    keyboard,
    resize_keyboard: true,
  })
  userStates[chatId] = STATES.EDIT_ITEM
}

const showItemsToFlag = async (chatId) => {
  const products = await fetchAllProducts()
  if (products.length === 0) {
    await sendMessage(chatId, "There are no items to manage flags for.", manage_items_keyboard)
    userStates[chatId] = STATES.MANAGE_ITEMS
    return
  }
  const idMapping = {}
  const keyboard = products.map((data) => {
    const shortId = truncateId(data.id)
    idMapping[shortId] = data.id
    return [`🏷️ ${shortId} - ${data.name}`]
  })
  keyboard.push(["🔙 Back to Item Management"])

  userContext[chatId].productIdMapping = idMapping

  await sendMessage(chatId, "Select an item to manage its flags:", {
    keyboard,
    resize_keyboard: true,
  })
  userStates[chatId] = STATES.MANAGE_ITEM_FLAGS
}

// Webhook endpoint
app.post("/webhook", async (req, res) => {
  const update = req.body
  // Handle inline button callbacks
  if (update.callback_query) {
    const { data, from, message } = update.callback_query
    const chatId = from.id
    const messageId = message.message_id

    await answerCallbackQuery(update.callback_query.id)

    // --- Order Actions (Complete/Cancel) ---
    if (data.startsWith("complete_") || data.startsWith("cancel_")) {
      if (!OWNER_CHAT_IDS.includes(chatId)) return res.sendStatus(200)

      const [action, orderId] = data.split("_") // orderId is a UUID string

      // 1. Fetch current order status
      const { data: orderData, error: fetchError } = await supabase
        .from("orders")
        .select("status, user_id, profiles(name)")
        .eq("id", orderId)
        .single()

      if (fetchError || !orderData) {
        console.error("Error fetching order for action:", fetchError)
        await editMessageText(
          chatId,
          messageId,
          `Error processing Order ID: ${orderId}. It may have already been handled.`,
        )
        return res.sendStatus(200)
      }

      if (orderData.status !== "PENDING") {
        await editMessageText(chatId, messageId, `Order #${orderId.substring(0, 8)}... has already been handled.`)
        return res.sendStatus(200)
      }

      const newStatus = action === "complete" ? "COMPLETED" : "CANCELED"
      const customerId = orderData.user_id
      const customerName = orderData.profiles.name || "customer"
      const shortOrderId = orderId.substring(0, 8)

      // 2. Update DB
      const { error: updateError } = await supabase.from("orders").update({ status: newStatus }).eq("id", orderId)

      if (updateError) {
        console.error("Error updating order status:", updateError)
        await editMessageText(chatId, messageId, `Database error when setting Order #${shortOrderId} to ${newStatus}.`)
        return res.sendStatus(200)
      }

      // 3. Send messages
      if (action === "complete") {
        await editMessageText(chatId, messageId, `Order #${shortOrderId} has been marked as complete.`)
        await sendMessage(
          customerId,
          `✅ Great news, ${customerName}! Your order #${shortOrderId} has been completed and is on its way. Thank you!`,
        )
      } else if (action === "cancel") {
        await editMessageText(chatId, messageId, `Order #${shortOrderId} has been marked as canceled.`)
        await sendMessage(
          customerId,
          `❌ We regret to inform you that your order #${shortOrderId} has been canceled. Please contact customer service for more info.`,
        )
      }
    }
    // --- Owner Pre-Order Confirmation ---
    else if (data.startsWith("ownerconfirm_")) {
      if (!OWNER_CHAT_IDS.includes(chatId)) return res.sendStatus(200)

      const preOrderId = data.split("_")[1]

      // Fetch preorder details from database
      const { data: preOrderData, error: fetchError } = await supabase
        .from("preorders")
        .select(
          "*, preorder_items(unit_price_at_order, product_id, products(name, price)), profiles(name, username, phone_number)",
        )
        .eq("id", preOrderId)
        .single()

      if (fetchError || !preOrderData) {
        console.error("Error fetching preorder:", fetchError)
        await editMessageText(chatId, messageId, "This pre-order is no longer available or has been processed.")
        return res.sendStatus(200)
      }

      if (preOrderData.status !== "PENDING") {
        await editMessageText(chatId, messageId, "This pre-order has already been processed.")
        return res.sendStatus(200)
      }

      const customerId = preOrderData.user_id
      const customerName = preOrderData.profiles.name || "N/A"
      const itemsStr = preOrderData.preorder_items.map((item) => item.products.name).join(", ")
      const shortPreOrderId = preOrderId.substring(0, 8)

      // Send notification to customer with confirm/cancel buttons
      const notificationMessage = `🎉 *Good news, ${customerName}!* 🎉\n\nThe item(s) you pre-ordered (${itemsStr}) are now available for delivery!\n\nWould you like to confirm your order now?`
      const keyboard = {
        inline_keyboard: [
          [
            { text: "✅ Confirm Order", callback_data: `confirm_pre_order_${preOrderId}` },
          ],
        ],
      }

      await sendMessage(customerId, notificationMessage, keyboard)
      await editMessageText(
        chatId,
        messageId,
        `✅ Notification sent to ${customerName} to confirm their pre-order #${shortPreOrderId}.`,
      )
    }
    // --- Customer Pre-Order Confirmation ---
    else if (data.startsWith("confirm_pre_order_")) {
      const preOrderId = data.split("confirm_pre_order_")[1]

      // 1. Fetch preorder details
      const { data: preOrderData, error: fetchError } = await supabase
        .from("preorders")
        .select(
          "*, preorder_items(unit_price_at_order, product_id, products(name, price)), profiles(name, username, phone_number)",
        )
        .eq("id", preOrderId)
        .eq("user_id", chatId)
        .single()

      if (fetchError || !preOrderData) {
        console.error("Error fetching preorder for confirmation:", fetchError)
        await editMessageText(chatId, messageId, "❌ Sorry, this pre-order is no longer available.")
        return res.sendStatus(200)
      }

      if (preOrderData.status !== "PENDING") {
        await editMessageText(chatId, messageId, "This pre-order has already been processed.")
        return res.sendStatus(200)
      }

      // 2. Create new order in orders table
      const { data: newOrder, error: orderError } = await supabase
        .from("orders")
        .insert({
          user_id: chatId,
          order_note: preOrderData.order_note || "Confirmed from pre-order",
        })
        .select()
        .single()

      if (orderError) {
        console.error("Error creating order from preorder:", orderError)
        await editMessageText(
          chatId,
          messageId,
          "❌ Sorry, there was an error confirming your order. Please contact support.",
        )
        return res.sendStatus(200)
      }

      const newOrderId = newOrder.id

      // 3. Copy items from preorder_items to order_items
      const orderItemsToInsert = preOrderData.preorder_items.map((item) => ({
        order_id: newOrderId,
        product_id: item.product_id,
        unit_price_at_order: item.unit_price_at_order,
      }))

      const { error: itemsError } = await supabase.from("order_items").insert(orderItemsToInsert)

      if (itemsError) {
        console.error("Error inserting order items from preorder:", itemsError)
        await editMessageText(
          chatId,
          messageId,
          "❌ Sorry, there was an error processing your order items. Please contact support.",
        )
        return res.sendStatus(200)
      }

      // 4. Delete from preorder_items (cascade will handle this, but explicit is better)
      const { error: deleteItemsError } = await supabase.from("preorder_items").delete().eq("order_id", preOrderId)

      // 5. Delete from preorders table
      const { error: deletePreorderError } = await supabase.from("preorders").delete().eq("id", preOrderId)

      if (deletePreorderError) {
        console.error("Error deleting preorder:", deletePreorderError)
        // Order is created, so we continue but log the error
      }

      const shortOrderId = newOrderId.substring(0, 8)
      const itemsStr = preOrderData.preorder_items.map((item) => item.products.name).join(", ")
      const customerName = preOrderData.profiles.name

      // 6. Notify customer
      await editMessageText(
        chatId,
        messageId,
        `🎉 *Your order has been confirmed!* 🎉\n\nYour order ID is *#${shortOrderId}*.\nItems: ${itemsStr}\n\nWe'll be in touch soon!`,
      )

      // 7. Notify owner
      const total = preOrderData.preorder_items.reduce((sum, item) => sum + item.unit_price_at_order, 0)
      const ownerItemsStr = preOrderData.preorder_items
        .map((item) => `- ${item.products.name} ($${item.unit_price_at_order.toFixed(2)})`)
        .join("\n")
      const ownerNotification = `🎉 *PRE-ORDER CONFIRMED BY CUSTOMER!* 🎉\n\n*Order ID:* #${shortOrderId}\n*Customer:* ${customerName}\n*Username:* @${preOrderData.profiles.username || "N/A"}\n*Phone:* ${preOrderData.profiles.phone_number || "N/A"}\n*Items:*\n${ownerItemsStr}\n\n*Total Price:* $${total.toFixed(2)}\n*Note:* ${preOrderData.order_note || "None"}`

      for (const ownerId of OWNER_CHAT_IDS) {
        await sendMessage(ownerId, ownerNotification)
      }
    }    
  }

  // Handle regular messages
  if (update.message) {
    const message = update.message
    const chatId = message.chat.id
    const text = message.text
    const contact = message.contact
    const currentState = userStates[chatId]

    if (!userContext[chatId]) userContext[chatId] = {}

    if (!currentState && text !== "/start") {
      // Check if user has a profile
      const profile = await getProfile(chatId)
      
      if (profile) {
        // User exists, set them to main menu
        userContext[chatId].profile = profile
        userStates[chatId] = STATES.MAIN_MENU
        
        const keyboard = OWNER_CHAT_IDS.includes(chatId) 
          ? main_menu_keyboard_owner 
          : main_menu_keyboard_customer
        
        await sendMessage(
          chatId, 
          `Welcome back, ${profile.name}! What would you like to do?`, 
          keyboard
        )
        return res.sendStatus(200)
      } else {
        // New user, start registration
        userContext[chatId].profile = { chat_id: chatId, username: message.from.username }
        await sendMessage(chatId, "Welcome! First, please enter your name.")
        userStates[chatId] = STATES.GET_NAME
        return res.sendStatus(200)
      }
    }

    // Ensure profile is loaded for all states
    if (!userContext[chatId].profile) {
      const profile = await getProfile(chatId)
      if (profile) userContext[chatId].profile = profile
    }

    if (text === "/start") {
      await handleStart(chatId, message.from)
      return res.sendStatus(200)
    }

    if (text === "🔙 Back to Main Menu") {
      await goBackToMainMenu(chatId)
      return res.sendStatus(200)
    }

    // State-based message handling
    switch (currentState) {
      case STATES.GET_NAME:
        userContext[chatId].profile.name = text
        await sendMessage(chatId, `Thank you, ${text}! Now, please share your phone number.`, phone_number_keyboard)
        userStates[chatId] = STATES.GET_PHONE_NUMBER
        break

      case STATES.GET_PHONE_NUMBER:
        const phoneNumber = contact ? contact.phone_number : text
        if (phoneNumber) {
          const { name, username } = userContext[chatId].profile
          const profileData = await saveProfile(chatId, name, username, phoneNumber)

          if (profileData) {
            userContext[chatId].profile = profileData
            await sendMessage(
              chatId,
              "Your phone number has been saved. You can now place orders!",
              main_menu_keyboard_customer,
            )
            userStates[chatId] = STATES.MAIN_MENU
          } else {
            await sendMessage(chatId, "❌ Error saving your profile. Please try again or contact support.")
            userStates[chatId] = STATES.GET_NAME
          }
        } else {
          await sendMessage(chatId, "Invalid phone number. Please use the button or type it in.")
        }
        break

      case STATES.MAIN_MENU:
        if (text === "🛍️ Browse Items") {
          await sendMessage(chatId, "Please select a category to browse:", browse_items_keyboard)
          userStates[chatId] = STATES.BROWSE_ITEMS
        } else if (text === "📝 Show Pending Orders") {
          console.error("Showing pending orders")

          const isOwner = OWNER_CHAT_IDS.includes(chatId)

          let query = supabase
            .from("orders")
            .select(
              "*, order_items(unit_price_at_order, product_id, products(name, price)), profiles(name, username, phone_number)",
            )
            .eq("status", "PENDING")

          if (!isOwner) {
            query = query.eq("user_id", chatId)
          }

          const { data: ordersToShow, error } = await query

          if (error) {
            console.error("Error fetching pending orders:", error)
            await sendMessage(chatId, "❌ An error occurred while fetching orders.")
            break
          }

          if (ordersToShow.length === 0) {
            await sendMessage(chatId, isOwner ? "There are no pending orders." : "You have no pending orders.")
            break
          }

          if (isOwner) {
            for (const order of ordersToShow) {
              const userInfo = order.profiles || {}
              const itemsStr = order.order_items
                .map((item) => `    - ${item.products.name} ($${item.unit_price_at_order.toFixed(2)})`)
                .join("\n")
              const total = order.order_items.reduce((sum, item) => sum + item.unit_price_at_order, 0)
              const shortOrderId = order.id.substring(0, 8)
              const details = `*Order #${shortOrderId}*\n*Customer:* ${userInfo.name || "N/A"}\n*Username:* @${userInfo.username || "N/A"}\n*Phone:* ${userInfo.phone_number || "N/A"}\n*Items:*\n${itemsStr}\n*Total Price:* $${total.toFixed(2)}\n*Note:* ${order.order_note || "None"}`
              const inline_keyboard = {
                inline_keyboard: [
                  [
                    { text: "✅ Complete", callback_data: `complete_${order.id}` },
                    { text: "❌ Cancel", callback_data: `cancel_${order.id}` },
                  ],
                ],
              }
              await sendMessage(chatId, details, inline_keyboard)
            }
          } else {
            let summary = "📝 *Your Pending Orders*\n\n"
            for (const order of ordersToShow) {
              const itemsStr = order.order_items
                .map((item) => `- ${item.products.name} ($${item.unit_price_at_order.toFixed(2)})`)
                .join("\n")
              const total = order.order_items.reduce((sum, item) => sum + item.unit_price_at_order, 0)
              const shortOrderId = order.id.substring(0, 8)
              summary += `*Order #${shortOrderId}*\n*Items:*\n${itemsStr}\n*Total Price:* $${total.toFixed(2)}\n*Note:* ${order.order_note || "None"}\n------------------------\n`
            }
            await sendMessage(chatId, summary)
          }
        } else if (text === "🙋‍♂️ Customer Service") {
          await sendMessage(chatId, "Please type your message. Type 'cancel' to return.", { remove_keyboard: true })
          userStates[chatId] = STATES.CUSTOMER_SERVICE
        } else if (text === "📋 Manage Items" && OWNER_CHAT_IDS.includes(chatId)) {
          await sendMessage(chatId, "*Item Management*\n\nWhat would you like to do?", manage_items_keyboard)
          userStates[chatId] = STATES.MANAGE_ITEMS
        } else if (text === "✅ Show Completed Orders" && OWNER_CHAT_IDS.includes(chatId)) {
          const { data: completedOrders, error } = await supabase
            .from("orders")
            .select("id, order_items(unit_price_at_order), profiles(name)")
            .eq("status", "COMPLETED")

          let summary = "✅ *Completed Orders*\n\n"
          if (error || completedOrders.length === 0) {
            summary = "There are no completed orders yet."
          } else {
            for (const order of completedOrders) {
              const total = order.order_items.reduce((sum, item) => sum + item.unit_price_at_order, 0)
              summary += `*Order #${order.id.substring(0, 8)}*\n*Customer:* ${order.profiles.name || "N/A"}\n*Total Price:* $${total.toFixed(2)}\n------------------------\n`
            }
          }
          await sendMessage(chatId, summary)
        } else if (text === "❌ Show Canceled Orders" && OWNER_CHAT_IDS.includes(chatId)) {
          const { data: canceledOrders, error } = await supabase
            .from("orders")
            .select("id, order_items(unit_price_at_order), profiles(name)")
            .eq("status", "CANCELED")

          let summary = "❌ *Canceled Orders*\n\n"
          if (error || canceledOrders.length === 0) {
            summary = "There are no canceled orders yet."
          } else {
            for (const order of canceledOrders) {
              const total = order.order_items.reduce((sum, item) => sum + item.unit_price_at_order, 0)
              summary += `*Order #${order.id.substring(0, 8)}*\n*Customer:* ${order.profiles.name || "N/A"}\n*Total Price:* $${total.toFixed(2)}\n------------------------\n`
            }
          }
          await sendMessage(chatId, summary)
        } else if (text === "📦 Manage Pre-orders" && OWNER_CHAT_IDS.includes(chatId)) {
          // Fetch all pending preorders
          const { data: pendingPreorders, error } = await supabase
            .from("preorders")
            .select(
              "*, preorder_items(unit_price_at_order, product_id, products(name, price)), profiles(name, username, phone_number)",
            )
            .eq("status", "PENDING")
            .order("created_at", { ascending: false })

          if (error) {
            console.error("Error fetching pending preorders:", error)
            await sendMessage(chatId, "❌ An error occurred while fetching pre-orders.")
            break
          }

          if (pendingPreorders.length === 0) {
            await sendMessage(chatId, "There are no pending pre-orders.", manage_pre_orders_keyboard)
            userStates[chatId] = STATES.MANAGE_PRE_ORDERS
            break
          }

          // Display each preorder with a confirm button
          for (const preorder of pendingPreorders) {
            const userInfo = preorder.profiles || {}
            const itemsStr = preorder.preorder_items
              .map((item) => `    - ${item.products.name} ($${item.unit_price_at_order.toFixed(2)})`)
              .join("\n")
            const total = preorder.preorder_items.reduce((sum, item) => sum + item.unit_price_at_order, 0)
            const shortPreOrderId = preorder.id.substring(0, 8)

            const details = `📦 *Pre-order #${shortPreOrderId}*\n*Customer:* ${userInfo.name || "N/A"}\n*Username:* @${userInfo.username || "N/A"}\n*Phone:* ${userInfo.phone_number || "N/A"}\n*Items:*\n${itemsStr}\n*Total Price:* $${total.toFixed(2)}\n*Note:* ${preorder.order_note || "None"}`

            const inline_keyboard = {
              inline_keyboard: [[{ text: "✅ Confirm Availability", callback_data: `ownerconfirm_${preorder.id}` }]],
            }

            await sendMessage(chatId, details, inline_keyboard)
          }

          await sendMessage(
            chatId,
            "Above are all pending pre-orders. Click 'Confirm Availability' when items are ready.",
            manage_pre_orders_keyboard,
          )
          userStates[chatId] = STATES.MANAGE_PRE_ORDERS
        }
        break

      case STATES.MANAGE_PRE_ORDERS:
        if (text === "🔙 Back to Main Menu") await goBackToMainMenu(chatId)
        break

      case STATES.BROWSE_ITEMS:
        let queryProducts = supabase.from("products").select("*")
        let isPreOrder = false

        if (text === "🛒 All Items") {
          queryProducts = queryProducts
            .eq("pre_order", false)
            .order("trending", { ascending: false })
            .order("name", { ascending: true })
        } else if (text === "🆕 Pre-order") {
          queryProducts = queryProducts.eq("pre_order", true).order("name", { ascending: true })
          isPreOrder = true
        } else if (text === "🔎 Search") {
          await sendMessage(chatId, "Please enter the item name:", { remove_keyboard: true })
          userStates[chatId] = STATES.SEARCH_ITEM
          break
        } else break

        const { data: productsToShow, error: fetchError } = await queryProducts

        if (fetchError) {
          console.error("Error fetching products for browse:", fetchError)
          await sendMessage(chatId, "❌ An error occurred while fetching products.")
          break
        }

        if (productsToShow.length === 0) {
          await sendMessage(chatId, "Sorry, no items in this category right now.", browse_items_keyboard)
          userStates[chatId] = STATES.BROWSE_ITEMS
        } else {
          userContext[chatId].current_items = productsToShow.reduce((acc, p) => {
            acc[p.id] = p
            return acc
          }, {})
          userContext[chatId].productIdMapping = productsToShow.reduce((acc, p) => {
            acc[truncateId(p.id)] = p.id
            return acc
          }, {})
          const keyboard = getProductListKeyboard(productsToShow)
          await sendMessage(chatId, "Select an item. Tap 'Done' when finished.", keyboard)
          userContext[chatId].current_order = { items: [], note: "", isPreOrder: isPreOrder }
          userStates[chatId] = STATES.NEW_ORDER
        }
        break

      case STATES.SEARCH_ITEM:
        const query = text.toLowerCase()
        const { data: foundProducts, error: searchError } = await supabase
          .from("products")
          .select("*")
          .ilike("name", `%${query}%`)

        if (searchError) {
          console.error("Error searching products:", searchError)
          await sendMessage(chatId, "❌ An error occurred during search.")
          break
        }

        if (foundProducts.length === 0) {
          await sendMessage(chatId, "No items matched your search.", browse_items_keyboard)
          userStates[chatId] = STATES.BROWSE_ITEMS
        } else {
          userContext[chatId].current_items = foundProducts.reduce((acc, p) => {
            acc[p.id] = p
            return acc
          }, {})
          userContext[chatId].productIdMapping = foundProducts.reduce((acc, p) => {
            acc[truncateId(p.id)] = p.id
            return acc
          }, {})
          const keyboard = getProductListKeyboard(foundProducts)
          await sendMessage(chatId, "Here are the matching items. Select one or tap 'Done'.", keyboard)
          userContext[chatId].current_order = {
            items: [],
            note: "",
            isPreOrder: foundProducts.some((p) => p.pre_order),
          }
          userStates[chatId] = STATES.NEW_ORDER
        }
        break

      case STATES.NEW_ORDER:
        if (text === "✅ Done") {
          if (!userContext[chatId].current_order || userContext[chatId].current_order.items.length === 0) {
            await sendMessage(chatId, "You haven't added any items yet.")
          } else {
            const isPreOrderFlow = userContext[chatId].current_order.items.some((item) => item.pre_order)
            if (isPreOrderFlow) {
              await sendMessage(
                chatId,
                "Pre-order has been placed. Returning to the main menu.",
                main_menu_keyboard_customer,
              )
              userStates[chatId] = STATES.MAIN_MENU
            } else {
              await sendMessage(chatId, "Please add a note for your order.", note_keyboard)
              userStates[chatId] = STATES.GET_NOTE
            }
          }
          break
        }

        const truncatedItemId = text.split(" - ")[0]
        const fullItemId = userContext[chatId].productIdMapping?.[truncatedItemId]
        const productData = userContext[chatId].current_items?.[fullItemId]

        if (!productData) {
          await sendMessage(chatId, "This item is not available. Please select another.")
          break
        }
        if (productData.sold_out && !productData.pre_order) {
          await sendMessage(chatId, "This item is currently sold out.")
          break
        }

        if (productData.pre_order) {
          const userInfo = userContext[chatId].profile

          // 1. Create preorder in database
          const { data: newPreorder, error: preorderError } = await supabase
            .from("preorders")
            .insert({
              user_id: chatId,
              order_note: `Pre-order for ${productData.name}`,
            })
            .select()
            .single()

          if (preorderError) {
            console.error("Error creating preorder:", preorderError)
            await sendMessage(chatId, "❌ Sorry, there was an error placing your pre-order. Please try again.")
            break
          }

          const newPreorderId = newPreorder.id

          // 2. Create preorder item
          const { error: preorderItemError } = await supabase.from("preorder_items").insert({
            order_id: newPreorderId,
            product_id: productData.id,
            unit_price_at_order: productData.price,
          })

          if (preorderItemError) {
            console.error("Error creating preorder item:", preorderItemError)
            await sendMessage(chatId, "❌ Sorry, there was an error processing your pre-order item. Please try again.")
            break
          }

          const shortPreorderId = newPreorderId.substring(0, 8)

          // 3. Notify owner
          const ownerNotification = `📝 *NEW PRE-ORDER!* 🎉\n\n*Pre-order ID:* #${shortPreorderId}\n*Customer:* ${userInfo.name || "N/A"}\n*Username:* @${userInfo.username || "N/A"}\n*Phone:* ${userInfo.phone_number || "N/A"}\n*Item:* ${productData.name} ($${productData.price.toFixed(2)})`

          for (const ownerId of OWNER_CHAT_IDS) {
            await sendMessage(ownerId, ownerNotification)
          }

          // 4. Confirm to customer
          await sendMessage(
            chatId,
            `✅ Your pre-order for *${productData.name}* has been placed!\n\nPre-order ID: #${shortPreorderId}\n\nWe'll notify you when it's available for delivery.`,
            main_menu_keyboard_customer,
          )
          userStates[chatId] = STATES.MAIN_MENU
          delete userContext[chatId].current_order
          break
        }

        userContext[chatId].current_order.items.push(productData)
        await sendMessage(chatId, `${productData.name} has been added. Select another or tap 'Done'.`)
        break

      case STATES.GET_NOTE:
        const note = text === "🚫 Nothing to Add" ? "No note provided." : text
        userContext[chatId].current_order.order_note = note

        const order = userContext[chatId].current_order
        const itemsStr = order.items.map((item) => `- ${item.name} ($${item.price.toFixed(2)})`).join("\n")
        const total = order.items.reduce((sum, item) => sum + item.price, 0)
        const summary = `*Order Summary*\n\n*Items:*\n${itemsStr}\n\n*Total Price:* $${total.toFixed(2)}\n*Note:* ${order.order_note}\n*Phone Number:* ${userContext[chatId].profile.phone_number}`
        const confirmKeyboard = { keyboard: [["✅ Confirm Order"], ["🔙 Back to Main Menu"]], resize_keyboard: true }
        await sendMessage(chatId, summary, confirmKeyboard)
        userStates[chatId] = STATES.CONFIRM_ORDER
        break

      case STATES.CONFIRM_ORDER:
        if (text === "✅ Confirm Order") {
          const finalOrder = userContext[chatId].current_order
          const profile = userContext[chatId].profile

          const { data: newOrder, error: orderError } = await supabase
            .from("orders")
            .insert({
              user_id: chatId,
              order_note: finalOrder.order_note,
            })
            .select()
            .single()

          if (orderError) {
            console.error("Error creating new order:", orderError)
            await sendMessage(
              chatId,
              "❌ Sorry, there was a database error processing your order. Please try again or contact support.",
              main_menu_keyboard_customer,
            )
            userStates[chatId] = STATES.MAIN_MENU
            delete userContext[chatId].current_order
            break
          }

          const newOrderId = newOrder.id
          const orderItemsToInsert = finalOrder.items.map((item) => ({
            order_id: newOrderId,
            product_id: item.id,
            unit_price_at_order: item.price,
          }))

          const { error: itemsError } = await supabase.from("order_items").insert(orderItemsToInsert)

          if (itemsError) {
            console.error("Error inserting order items:", itemsError)
            await sendMessage(
              chatId,
              "⚠️ Your order was partially processed, but we had an issue saving the item details. Please contact customer service with your order ID.",
              main_menu_keyboard_customer,
            )
            userStates[chatId] = STATES.MAIN_MENU
            delete userContext[chatId].current_order
            break
          }

          const shortOrderId = newOrderId.substring(0, 8)

          const ownerItemsStr = finalOrder.items.map((item) => `- ${item.name} ($${item.price.toFixed(2)})`).join("\n")
          const ownerTotal = finalOrder.items.reduce((sum, item) => sum + item.price, 0)
          const ownerNotification = `🎉 *NEW ORDER RECEIVED!* 🎉\n\n*Order ID:* #${shortOrderId}\n*Customer:* ${profile.name}\n*Username:* @${profile.username}\n*Phone:* ${profile.phone_number}\n*Items:*\n${ownerItemsStr}\n\n*Total Price:* $${ownerTotal.toFixed(2)}\n*Note:* ${finalOrder.order_note}`
          for (const ownerId of OWNER_CHAT_IDS) {
            await sendMessage(ownerId, ownerNotification)
          }

          await sendMessage(
            chatId,
            `Order #${shortOrderId} has been confirmed! We'll be in touch.`,
            main_menu_keyboard_customer,
          )
          delete userContext[chatId].current_order
          userStates[chatId] = STATES.MAIN_MENU
        }
        break

      case STATES.CUSTOMER_SERVICE:
        if (text.toLowerCase() === "cancel") {
          await sendMessage(chatId, "Exited customer service.", main_menu_keyboard_customer)
          userStates[chatId] = STATES.MAIN_MENU
        } else {
          const customerInfo = userContext[chatId].profile || {}
          const messageToOwner = `*New Customer Service Message*\n\nFrom: ${customerInfo.name || "N/A"} (@${customerInfo.username || "N/A"})\nUser ID: ${chatId}\n\nMessage: ${text}`
          for (const ownerId of OWNER_CHAT_IDS) {
            await sendMessage(ownerId, messageToOwner)
          }
          await sendMessage(chatId, "Message sent! We will get back to you shortly.", main_menu_keyboard_customer)
          userStates[chatId] = STATES.MAIN_MENU
        }
        break

      case STATES.MANAGE_ITEMS:
        if (text === "➕ Add New Item") {
          await sendMessage(chatId, "Please provide the new item's name.", { remove_keyboard: true })
          userStates[chatId] = STATES.ADD_ITEM_NAME
        } else if (text === "📝 Edit/Remove Item") {
          await showItemsToEdit(chatId)
        } else if (text === "🏷️ Manage Flags") {
          await showItemsToFlag(chatId)
        }
        break

      case STATES.ADD_ITEM_NAME:
        userContext[chatId].newItem = { name: text }
        await sendMessage(chatId, "Now, enter the item's price (e.g., '1500').")
        userStates[chatId] = STATES.ADD_ITEM_PRICE
        break

      case STATES.ADD_ITEM_PRICE:
        const priceToAdd = Number.parseFloat(text)
        if (isNaN(priceToAdd) || priceToAdd <= 0) {
          await sendMessage(chatId, "Invalid price. Please enter a positive number.")
        } else {
          const { name } = userContext[chatId].newItem

          const { data, error } = await supabase
            .from("products")
            .insert([{ name, price: priceToAdd, sold_out: false, trending: false, pre_order: false }])
            .select()

          if (error) {
            console.error("Error adding product:", error)
            await sendMessage(chatId, "❌ Error adding item to the database. Please try again.")
          } else {
            await sendMessage(chatId, `Item '${name}' has been added!`, manage_items_keyboard)
            delete userContext[chatId].newItem
            userStates[chatId] = STATES.MANAGE_ITEMS
          }
        }
        break

      case STATES.EDIT_ITEM:
        if (text === "🔙 Back to Item Management") {
          await goBackToMainMenu(chatId)
          break
        }
        const truncatedEditId = text.split(" - ")[0].replace("✏️ ", "")
        const selectedIdToEdit = userContext[chatId].productIdMapping?.[truncatedEditId] || truncatedEditId

        const { data: itemToEdit, error: fetchEditError } = await supabase
          .from("products")
          .select("*")
          .eq("id", selectedIdToEdit)
          .single()

        if (fetchEditError || !itemToEdit) {
          await sendMessage(chatId, "Invalid item selected or item not found. Please try again.")
          await showItemsToEdit(chatId)
          break
        }

        userContext[chatId].selectedItemCode = selectedIdToEdit
        const editKeyboard = {
          keyboard: [
            [`Change Price (${itemToEdit.price.toFixed(2)})`],
            [`Mark as ${itemToEdit.sold_out ? "Available" : "Sold Out"}`],
            ["🗑️ Delete Item"],
            ["🔙 Back to Item Management"],
          ],
          resize_keyboard: true,
        }
        await sendMessage(
          chatId,
          `*Editing: ${itemToEdit.name}*\n\nPrice: $${itemToEdit.price.toFixed(2)}\nSold Out: ${itemToEdit.sold_out ? "Yes" : "No"}`,
          editKeyboard,
        )
        userStates[chatId] = STATES.EDIT_ITEM_PRICE
        break

      case STATES.EDIT_ITEM_PRICE:
        const itemCodeToEdit = userContext[chatId].selectedItemCode
        if (!itemCodeToEdit) {
          userStates[chatId] = STATES.MANAGE_ITEMS
          break
        }

        if (text.startsWith("Change Price")) {
          await sendMessage(chatId, "Please enter the new price:", { remove_keyboard: true })
        } else if (text.startsWith("Mark as")) {
          const { data: currentItem, error: fetchErr } = await supabase
            .from("products")
            .select("sold_out, name")
            .eq("id", itemCodeToEdit)
            .single()

          if (fetchErr || !currentItem) {
            await sendMessage(chatId, "Error fetching current status.")
            await showItemsToEdit(chatId)
            break
          }

          const newSoldOutStatus = !currentItem.sold_out

          const { error: updateError } = await supabase
            .from("products")
            .update({ sold_out: newSoldOutStatus })
            .eq("id", itemCodeToEdit)

          if (updateError) {
            console.error("Error updating sold_out status:", updateError)
            await sendMessage(chatId, "❌ Database error when updating status.")
            break
          }

          const status = newSoldOutStatus ? "sold out" : "available"
          await sendMessage(chatId, `${currentItem.name} has been marked as *${status}*.`)
          await showItemsToEdit(chatId)
        } else if (text === "🗑️ Delete Item") {
          const { data: itemToDelete, error: fetchDeleteErr } = await supabase
            .from("products")
            .select("name")
            .eq("id", itemCodeToEdit)
            .single()

          if (fetchDeleteErr || !itemToDelete) {
            await sendMessage(chatId, "Error fetching item name for deletion.")
            await showItemsToEdit(chatId)
            break
          }

          const { error: deleteError } = await supabase.from("products").delete().eq("id", itemCodeToEdit)

          if (deleteError) {
            console.error("Error deleting product:", deleteError)
            await sendMessage(chatId, `❌ Database error when deleting item. \n\n Error is: ${deleteError.message}`)
            break
          }

          await sendMessage(chatId, `Item '${itemToDelete.name}' has been deleted.`)
          await showItemsToEdit(chatId)
        } else if (text === "🔙 Back to Item Management") {
          await goBackToMainMenu(chatId)
        } else {
          const newPrice = Number.parseFloat(text)
          if (isNaN(newPrice) || newPrice <= 0) {
            await sendMessage(chatId, "Invalid price. Please enter a positive number.")
          } else {
            const { data: updatedItem, error: priceUpdateError } = await supabase
              .from("products")
              .update({ price: newPrice })
              .eq("id", itemCodeToEdit)
              .select("name")
              .single()

            if (priceUpdateError) {
              console.error("Error updating price:", priceUpdateError)
              await sendMessage(chatId, "❌ Database error when updating price.")
              break
            }

            await sendMessage(chatId, `Price for ${updatedItem.name} updated to $${newPrice.toFixed(2)}.`)
            await showItemsToEdit(chatId)
          }
        }
        break

      case STATES.MANAGE_ITEM_FLAGS:
        if (text === "🔙 Back to Item Management") {
          await goBackToMainMenu(chatId)
          break
        }

        let itemIdToFlag = userContext[chatId].flagItemCode

        if (text.startsWith("🏷️ ")) {
          const truncatedFlagId = text.split(" - ")[0].replace("🏷️ ", "")
          itemIdToFlag = userContext[chatId].productIdMapping?.[truncatedFlagId] || truncatedFlagId
          userContext[chatId].flagItemCode = itemIdToFlag
        }

        if (!itemIdToFlag) {
          await sendMessage(chatId, "Something went wrong. Please select an item again.")
          await showItemsToFlag(chatId)
          break
        }

        const { data: itemToFlag, error: flagFetchError } = await supabase
          .from("products")
          .select("*")
          .eq("id", itemIdToFlag)
          .single()

        if (flagFetchError || !itemToFlag) {
          await sendMessage(chatId, "Invalid item selected or item not found.")
          await showItemsToFlag(chatId)
          break
        }

        if (text.startsWith("🏷️ ")) {
          const flagKeyboard = {
            keyboard: [
              [`${itemToFlag.trending ? "Remove" : "Set"} as Trending`],
              [`${itemToFlag.pre_order ? "Remove" : "Set"} as Pre-order`],
              ["🔙 Back to Item Management"],
            ],
            resize_keyboard: true,
          }
          await sendMessage(
            chatId,
            `*Managing Flags for ${itemToFlag.name}*\n\nTrending: ${itemToFlag.trending ? "Yes" : "No"}\nPre-order: ${itemToFlag.pre_order ? "Yes" : "No"}`,
            flagKeyboard,
          )
        } else if (text.includes("Trending") || text.includes("Pre-order")) {
          let updateData = {}
          let status

          if (text.includes("Trending")) {
            updateData = { trending: !itemToFlag.trending }
            status = updateData.trending ? "set as trending" : "no longer trending"
          } else if (text.includes("Pre-order")) {
            updateData = { pre_order: !itemToFlag.pre_order }
            if (updateData.pre_order) {
              updateData.sold_out = false
            }
            status = updateData.pre_order ? "set for pre-order" : "no longer a pre-order item"
          } else {
            break
          }

          const { error: updateFlagError } = await supabase.from("products").update(updateData).eq("id", itemIdToFlag)

          if (updateFlagError) {
            console.error("Error updating flag:", updateFlagError)
            await sendMessage(chatId, "❌ Database error when updating flag.")
            break
          }

          await sendMessage(chatId, `${itemToFlag.name} is now *${status}*.`)
          await showItemsToFlag(chatId)
        }
        break
    }

    // Owner replying to a customer service message
    if (
      OWNER_CHAT_IDS.includes(chatId) &&
      message.reply_to_message &&
      message.reply_to_message.text.includes("User ID:")
    ) {
      const replyText = message.reply_to_message.text
      const match = replyText.match(/User ID: (\d+)/)
      if (match && match[1]) {
        const customerId = Number.parseInt(match[1], 10)
        await sendMessage(customerId, `*🙋‍♂️ Customer Service:* ${text}`)
        await sendMessage(chatId, "Reply sent to customer.")
      }
    }
  }
  res.sendStatus(200)
})

// Health check
app.get("/", (req, res) => {
  res.send("Server is running!")
})

// Start server
app.listen(PORT, "0.0.0.0", () => {
  console.log(`Server running on http://localhost:${PORT}`)
  console.log("Remember to set your webhook to point to this server's public URL + /webhook")
})

export default app

if (process.env.NODE_ENV !== "production") {
  app.listen(PORT, () => {
    console.log(`Server running locally on http://localhost:${PORT}`)
    console.log("Set your webhook to: YOUR_NGROK_URL/webhook")
  })

}
