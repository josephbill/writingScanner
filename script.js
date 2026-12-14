function domReady(fn) {
    if (document.readyState === "complete" || document.readyState === "interactive") {
      setTimeout(fn, 1000);
    } else {
      document.addEventListener("DOMContentLoaded", fn);
    }
  }
  
  domReady(function () {
    // DOM elements
    const statusIndicator = document.getElementById("scan-indicator");
    const statusText = document.getElementById("status-text");
    const ticketCount = document.getElementById("ticket-count");
    const scannedCount = document.getElementById("scanned-count");
    const totalCount = document.getElementById("total-count");
    const currentTicket = document.getElementById("current-ticket");
    const ticketDetails = document.getElementById("ticket-details");
    const processBtn = document.getElementById("process-btn");
    const cancelBtn = document.getElementById("cancel-btn");
    const scanHistory = document.getElementById("scan-history");
    const successSound = document.getElementById("success-sound");
    const errorSound = document.getElementById("error-sound");
    const scanSearch = document.getElementById("scan-search");
    const clearSearch = document.getElementById("clear-search");
    const clearScans = document.getElementById("clear-all-scans");
  
    // State management
    let currentOrder = null;
    let scannedTickets = JSON.parse(localStorage.getItem("scannedTickets")) || [];
    // Shared list of special ticket order numbers (lowercase)
    const SPECIAL_TICKETS = ['complimentary', 'mpesa', 'sponsors', 'sfa-c'];
    // Backend that keeps the shared check-in count for every scanner device
    const API_BASE = 'https://adverteyez.onrender.com';
    const COUNT_LOOKUP_TIMEOUT_MS = 8000;
    let lookupInFlight = false;
    let checkInInFlight = false;
    let lastLookup = { text: '', time: 0 };

    function escapeHtml(value) {
      return String(value == null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function isSpecialOrder(orderNumber) {
      return !!orderNumber && SPECIAL_TICKETS.includes(orderNumber.toLowerCase());
    }

    // Same keys the scanner has always used for its local history
    function getTrackingKey(order) {
      return isSpecialOrder(order.order_number)
        ? `${order.first_name}_${order.order_number}`
        : order.order_number;
    }

    // Check-ins this device knows about (used only when the server can't be reached)
    function getLocalScanCount(order) {
      const orderData = getScansByOrderNumber().get(getTrackingKey(order));
      if (!orderData) return 0;
      return Math.max(orderData.scans.length, orderData.order.scannedCount || 0);
    }

    // Shared count across all devices. Resolves to a number, or null when the
    // server can't be reached in time (the caller then uses this device's count).
    function fetchServerCount(order) {
      const params = new URLSearchParams({
        order_number: order.order_number,
        first_name: order.client_name,
        prod_title: order.prod_title
      });
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), COUNT_LOOKUP_TIMEOUT_MS) : null;
      return fetch(`${API_BASE}/order_attendance?${params.toString()}`, controller ? { signal: controller.signal } : {})
        .then(response => response.ok ? response.json() : null)
        .then(data => (data && data.success && typeof data.checked_in === 'number') ? data.checked_in : null)
        .catch(() => null)
        .finally(() => { if (timer) clearTimeout(timer); });
    }
  
    // Enhanced scan grouping with special ticket handling
    function getScansByOrderNumber() {
      const ordersMap = new Map();
      
      scannedTickets.forEach(scan => {
        // Use composite key for special tickets (firstname + order_number)
        const isSpecialTicket = scan.order_number && SPECIAL_TICKETS.includes(scan.order_number.toLowerCase());
        const trackingKey = isSpecialTicket 
          ? `${scan.first_name}_${scan.order_number}` 
          : scan.order_number;
          
        if (!ordersMap.has(trackingKey)) {
          ordersMap.set(trackingKey, {
            order: scan,
            scans: [],
            fulfilled: false,
            lastScanTime: 0,
            quantity: scan.quantity || 1 // Default to 1 if not specified
          });
        }
        
        const orderData = ordersMap.get(trackingKey);
        orderData.scans.push(scan);
        
        // Track most recent scan time
        const scanTime = new Date(scan.timestamp).getTime();
        orderData.lastScanTime = Math.max(orderData.lastScanTime, scanTime);
        
        // Mark as fulfilled if any scan was a fulfillment
        if (scan.action === 'fulfillment' || scan.status === 'fulfilled') {
          orderData.fulfilled = true;
        }
      });
      
      return ordersMap;
    }
  
    // Enhanced scan history update
    function updateScanHistory(filter = '') {
      if (filter) {
        filterScans(filter);
        return;
      }
      
      const ordersMap = getScansByOrderNumber();
      const recentOrders = Array.from(ordersMap.values())
        .sort((a, b) => b.lastScanTime - a.lastScanTime) // Sort by most recent
        .slice(0, 5) // Get top 5
        .map(orderData => ({
          ...orderData.order,
          // the latest scan record carries the shared (all devices) count
          scannedCount: Math.max(orderData.scans.length, orderData.order.scannedCount || 0),
          quantity: orderData.quantity
        }));
      
      scanHistory.innerHTML = recentOrders.map(order => `
        <div class="scan-item ${order.status}">
          <span class="order-number">${order.order_number}</span>
          <span class="name">${escapeHtml(order.client_name || order.first_name)}</span>
          <span class="product">${order.prod_title}</span>
          <span class="status">${order.status}</span>
          <span class="count">${order.scannedCount || 1}/${order.quantity}</span>
          <span class="time">${new Date(order.timestamp).toLocaleTimeString()}</span>
        </div>
      `).join("");
    }
  
    // Search functionality
    function filterScans(searchTerm) {
      const allScans = scannedTickets.slice(0, 50);
      searchTerm = searchTerm.toLowerCase().trim();
      
      if (!searchTerm) {
        updateScanHistory();
        return;
      }
      
      const filtered = allScans.filter(scan => {
        return (
          scan.order_number.toLowerCase().includes(searchTerm) ||
          (scan.first_name && scan.first_name.toLowerCase().includes(searchTerm)) ||
          (scan.client_name && scan.client_name.toLowerCase().includes(searchTerm)) ||
          (scan.prod_title && scan.prod_title.toLowerCase().includes(searchTerm)) ||
          (scan.status && scan.status.toLowerCase().includes(searchTerm)));
      });
      
      scanHistory.innerHTML = filtered.map(ticket => {
        const highlight = (text, field) => {
          if (!text) return '';
          const str = String(text);
          const index = str.toLowerCase().indexOf(searchTerm);
          if (index >= 0) {
            const before = str.substring(0, index);
            const match = str.substring(index, index + searchTerm.length);
            const after = str.substring(index + searchTerm.length);
            return `${before}<span class="highlight">${match}</span>${after}`;
          }
          return str;
        };
        
        return `
          <div class="scan-item ${ticket.status}">
            <span class="order-number">${highlight(ticket.order_number, 'order_number')}</span>
            <span class="name">${highlight(escapeHtml(ticket.client_name || ticket.first_name), 'first_name')}</span>
            <span class="product">${highlight(ticket.prod_title, 'prod_title')}</span>
            <span class="status">${highlight(ticket.status, 'status')}</span>
            <span class="count">${ticket.scannedCount || 1}/${ticket.quantity}</span>
            <span class="time">${new Date(ticket.timestamp).toLocaleTimeString()}</span>
          </div>
        `;
      }).join("");
      
      if (filtered.length === 0) {
        scanHistory.innerHTML = '<div class="no-results">No matching scans found</div>';
      }
    }
  
    // Enhanced ticket info display with quantity tracking
    function showTicketInfo(order) {
      // Set default quantity if not provided
      order.quantity = order.quantity || 1;
      
      // Count comes from the server (all devices); falls back to this device
      const currentScans = order.scannedCount || 0;
      order.status = currentScans > 0 ? 'fulfilled' : 'unfulfilled';
      
      currentOrder = order;
      ticketDetails.innerHTML = `
        <p><strong>Order:</strong> ${order.order_number}</p>
        <p><strong>Client name:</strong> ${escapeHtml(order.client_name || order.first_name)}</p>
        <p><strong>Product:</strong> ${escapeHtml(order.prod_title)}</p>
        <p><strong>Quantity:</strong> ${order.quantity}</p>
        <p><strong>Scanned:</strong> ${currentScans}/${order.quantity}</p>
        <p><strong>Status:</strong> <span class="status-${order.status.toLowerCase()}">${order.status}</span></p>
        <p><strong>Seats:</strong> ${order.seats} / ${order.ticket}</p>
        ${order.countSource === 'local' ?
         '<p class="notice warning">Offline: count is from this device only.</p>' : ''}
        ${currentScans >= order.quantity ? 
         '<p class="notice warning">This ticket is fully redeemed.</p>' : 
         order.status === 'fulfilled' ? 
         '<p class="notice">Marking additional attendance.</p>' : ''}
      `;
      
      // Update count display
      scannedCount.textContent = currentScans;
      totalCount.textContent = order.quantity;
      ticketCount.classList.remove("hidden");
      
      // Update button state based on scan count
      processBtn.classList.remove("hidden");
      if (currentScans >= order.quantity) {
        processBtn.disabled = true;
        processBtn.textContent = 'Fully Redeemed';
        processBtn.classList.remove('btn-success', 'btn-primary');
        processBtn.classList.add('btn-secondary');
      } else if (order.status === 'fulfilled') {
        processBtn.disabled = false;
        processBtn.textContent = 'Mark Attendance';
        processBtn.classList.remove('btn-success', 'btn-secondary');
        processBtn.classList.add('btn-primary');
      } else {
        processBtn.disabled = false;
        processBtn.textContent = 'Fulfill Order';
        processBtn.classList.remove('btn-primary', 'btn-secondary');
        processBtn.classList.add('btn-success');
      }
      
      currentTicket.classList.remove("hidden");
    }
  
    // Update status display
    function updateStatus(status, message) {
      statusIndicator.className = `indicator ${status}`;
      statusText.textContent = message;
    }
  
    // Play sound feedback
    function playSound(type) {
      if (type === 'success') {
        successSound.currentTime = 0;
        successSound.play();
      } else {
        errorSound.currentTime = 0;
        errorSound.play();
      }
    }
  
    // Enhanced scan processing with quantity validation
    function processTicket() {
      if (!currentOrder || checkInInFlight) return;
      
      const order = currentOrder;
      const isSpecialTicket = isSpecialOrder(order.order_number);
      const currentScans = order.scannedCount || 0;
      
      // Validate against quantity
      if (currentScans >= order.quantity) {
        playSound('error');
        updateStatus('error', `Maximum scans (${order.quantity}) reached`);
        return;
      }
      
      updateStatus('processing', 'Processing...');
      checkInInFlight = true;
      processBtn.disabled = true;
      
      // Save the check-in to this device's history and update the screen
      const recordScan = (newCount, action, note) => {
        const scanRecord = {
          ...order,
          status: 'fulfilled',
          scannedCount: newCount,
          timestamp: new Date().toISOString(),
          action: action,
          quantity: order.quantity || 1
        };
        
        // Add to scan history
        scannedTickets.unshift(scanRecord);
        localStorage.setItem("scannedTickets", JSON.stringify(scannedTickets));
        
        playSound('success');
        order.scannedCount = newCount;
        
        const remaining = order.quantity - newCount;
        const suffix = note ? ` (${note})` : '';
        
        if (remaining > 0) {
          updateStatus('success', `Accepted (${newCount}/${order.quantity})${suffix}`);
          showTicketInfo(order);
        } else {
          updateStatus('success', `Fully redeemed!${suffix}`);
          setTimeout(() => {
            if (currentOrder !== order) return; // a new ticket was scanned meanwhile
            currentTicket.classList.add("hidden");
            updateStatus('ready', 'Ready to scan next ticket');
          }, 1500);
        }
        
        updateScanHistory();
      };
      
      const nextAction = currentScans > 0 ? 'attendance' : 'fulfillment';
      const payload = {
        order_id: order.order_id,
        first_name: order.client_name,
        order_number: order.order_number,
        quantity: order.quantity,
        prod_title: order.prod_title,
        status: "fulfilled"
      };
      
      // Old flow, used only if the server doesn't have /check_in yet
      const legacyCheckIn = () => {
        if (isSpecialTicket) return Promise.resolve();
        const endpoint = nextAction === 'attendance' ?
          `${API_BASE}/create_ticket_attendance` :
          `${API_BASE}/fulfill_order`;
        return fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        })
        .then(response => response.json())
        .then(data => {
          if (!(data.success || (data.details && data.details.fulfillment))) {
            throw new Error(data.message || 'Processing failed');
          }
        });
      };
      
      fetch(`${API_BASE}/check_in`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      })
      .then(response => response.json()
        .catch(() => ({}))
        .then(data => ({ httpStatus: response.status, data })))
      .then(({ httpStatus, data }) => {
        if (data.success) {
          recordScan(data.checked_in, data.action || nextAction, '');
          return;
        }
        if (httpStatus === 409) {
          // Another device already used the remaining places
          playSound('error');
          order.scannedCount = data.checked_in;
          updateStatus('error', data.message || `Ticket already redeemed ${order.quantity}/${order.quantity} times`);
          showTicketInfo(order);
          return;
        }
        if (httpStatus === 404 && data.success === undefined) {
          return legacyCheckIn().then(() => recordScan(currentScans + 1, nextAction, 'count on this device only'));
        }
        throw new Error(data.message || 'Processing failed');
      })
      .catch(error => {
        // Special tickets never needed the network: keep working offline
        if (isSpecialTicket && error instanceof TypeError) {
          recordScan(currentScans + 1, nextAction, 'offline, this device only');
          return;
        }
        playSound('error');
        console.error("Request failed:", error);
        updateStatus('error', error.message || "Network error");
        showTicketInfo(order);
      })
      .finally(() => {
        checkInInFlight = false;
      });
    }
  
    // Cancel current operation
    function cancelOperation() {
      currentTicket.classList.add("hidden");
      updateStatus('ready', 'Ready to scan');
    }
  
    // Enhanced QR code scanning with quantity validation
    function onScanSuccess(decodeText, decodeResult) {
      console.log("QR code data:", decodeText, decodeResult);
      
      // The camera keeps reading the same QR: ignore it while a check-in or
      // lookup is running, and don't look the same code up again for 3s
      if (checkInInFlight || lookupInFlight) return;
      if (decodeText === lastLookup.text && Date.now() - lastLookup.time < 3000) return;
      
      // Parse QR code data
      const orderId = decodeText.match(/Order ID:\s*(\d+)/)?.[1];
      const orderNumber = decodeText.match(/Order Number:\s*([A-Za-z0-9_\-]+)/)?.[1];
      // Name and title fields end at the line break (the QR lists one field per line)
      const firstName = decodeText.match(/First Name:[ \t]*([^\r\n]+)/)?.[1]?.trim();
      const lastname = decodeText.match(/Last Name:[ \t]*([^\r\n]+)/)?.[1]?.trim();
      const quantity = parseInt(decodeText.match(/Quantity:\s*(\d+)/)?.[1]) || 1;
      const prod_title = decodeText.match(/Product Title:[ \t]*([^\r\n]+)/)?.[1]?.trim();
      const productId = decodeText.match(/Product ID:\s*(\d+)/)?.[1];
      const seats = decodeText.match(/Seats:\s*([^\n]+)/)?.[1] || 'N/A';
      const ticket = decodeText.match(/Ticket:\s*([^\n]+)/)?.[1] || 'N/A';
      
      // Validate ticket
      const lowerOrderNumber = orderNumber ? orderNumber.toLowerCase() : '';
      const isSpecialTicket = SPECIAL_TICKETS.includes(lowerOrderNumber);
      
      // Special validation for complimentary tickets
      if (isSpecialTicket && !firstName) {
        playSound('error');
        updateStatus('error', 'Complimentary tickets require guest name');
        setTimeout(() => updateStatus('ready', 'Ready to scan'), 2000);
        return;
      }
      
      // Validate regular tickets - show exactly which field(s) failed to
      // parse ON SCREEN (no devtools access on a phone scanner), including
      // the raw QR text so a label/format mismatch is visible immediately.
      if (!isSpecialTicket) {
        const missing = [];
        if (!orderId) missing.push('Order ID');
        if (!orderNumber) missing.push('Order Number');
        if (!productId) missing.push('Product ID');

        if (missing.length > 0) {
          playSound('error');
          updateStatus('error', `Missing: ${missing.join(', ')}`);

          ticketDetails.innerHTML = `
            <p class="notice warning"><strong>Scan failed - missing field(s):</strong> ${missing.join(', ')}</p>
            <p><strong>Parsed so far:</strong></p>
            <ul style="margin:0 0 8px 16px; padding:0;">
              <li>Order ID: ${orderId || '<em>not found</em>'}</li>
              <li>Order Number: ${orderNumber || '<em>not found</em>'}</li>
              <li>First Name: ${firstName || '<em>not found</em>'}</li>
              <li>Last Name: ${lastname || '<em>not found</em>'}</li>
              <li>Quantity: ${quantity}</li>
              <li>Product Title: ${prod_title || '<em>not found</em>'}</li>
              <li>Product ID: ${productId || '<em>not found</em>'}</li>
              <li>Seats: ${seats}</li>
              <li>Ticket: ${ticket}</li>
            </ul>
            <p><strong>Raw QR text:</strong></p>
            <pre style="white-space: pre-wrap; word-break: break-word; background:#f4f4f4; padding:8px; border-radius:4px; font-size:12px;">${decodeText.replace(/</g, '&lt;')}</pre>
          `;

          // Show the panel but hide the fulfill button - there's nothing
          // valid to process, only the diagnostic info and a way to dismiss.
          ticketCount.classList.add("hidden");
          processBtn.classList.add("hidden");
          currentTicket.classList.remove("hidden");
          return;
        }
      }
      
      // Create order object
      const order = {
        order_id: orderId || 'N/A',
        order_number: orderNumber,
        first_name: firstName || 'Guest',
        lastname: lastname || '',
        client_name: [firstName || 'Guest', lastname].filter(Boolean).join(' '),
        quantity: quantity,
        prod_title: prod_title || (isSpecialTicket ? 'Special Ticket' : 'Unknown'),
        product_id: productId || 'N/A',
        seats: seats,
        ticket: ticket,
        status: isSpecialTicket ? 'fulfilled' : 'unfulfilled',
        scannedCount: 0
      };
      
      updateStatus('processing', 'Checking ticket...');
      lookupInFlight = true;
      
      fetchServerCount(order).then(serverCount => {
        lookupInFlight = false;
        lastLookup = { text: decodeText, time: Date.now() };
        
        const currentScans = serverCount !== null ? serverCount : getLocalScanCount(order);
        order.scannedCount = currentScans;
        order.countSource = serverCount !== null ? 'server' : 'local';
        
        // Check if already fully redeemed
        if (currentScans >= quantity) {
          playSound('error');
          currentTicket.classList.add("hidden"); // don't leave an older ticket on screen
          updateStatus('error', `Ticket already redeemed ${quantity}/${quantity} times`);
          setTimeout(() => updateStatus('ready', 'Ready to scan'), 2000);
          return;
        }
        
        updateStatus('scanned', 'Ticket scanned');
        showTicketInfo(order);
      });
    }
  
    // Event listeners
    processBtn.addEventListener('click', processTicket);
    cancelBtn.addEventListener('click', cancelOperation);
    
    scanSearch.addEventListener('input', (e) => {
      filterScans(e.target.value);
    });
  
    clearSearch.addEventListener('click', () => {
      scanSearch.value = '';
      updateScanHistory();
    });
  
    clearScans.addEventListener('click', () => {
      if (confirm('Are you sure you want to clear all scan history?')) {
        localStorage.removeItem("scannedTickets");
        scannedTickets = [];
        updateScanHistory();
        currentTicket.classList.add("hidden");
        updateStatus('ready', 'Ready to scan');
      }
    });
  
    scanSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        scanSearch.value = '';
        updateScanHistory();
      }
    });
  
    // Initialize scanner and UI
    updateScanHistory();
    const htmlscanner = new Html5QrcodeScanner("my-qr-reader", { 
      fps: 10, 
      qrbox: 250,
      supportedScanTypes: [Html5QrcodeScanType.SCAN_TYPE_CAMERA]
    });
    htmlscanner.render(onScanSuccess);
  });