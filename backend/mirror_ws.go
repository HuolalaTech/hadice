package backend

import (
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	mirrorFrameConfig   byte = 1
	mirrorFrameKeyframe byte = 2
	mirrorFrameDelta    byte = 3
	mirrorFrameJPEG     byte = 4
	mirrorBinaryHeader       = 13 // [1B type][8B pts BE][2B width BE][2B height BE]
)

var mirrorWSUpgrader = websocket.Upgrader{
	ReadBufferSize:  4096,
	WriteBufferSize: 256 * 1024,
	CheckOrigin:     func(r *http.Request) bool { return true },
}

type mirrorCodecPayload struct {
	Type       string `json:"type"`
	Transport  string `json:"transport"`
	CodecID    int    `json:"codecId"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	VideoScale int    `json:"videoScale"`
}

type mirrorWSMessage struct {
	msgType int
	data    []byte
	isKey   bool
	isCfg   bool
}

type mirrorWSClient struct {
	conn   *websocket.Conn
	send   chan mirrorWSMessage
	closed chan struct{}
	once   sync.Once
}

func (c *mirrorWSClient) close() {
	c.once.Do(func() {
		close(c.closed)
		_ = c.conn.Close()
	})
}

type mirrorWSSession struct {
	mu           sync.Mutex
	deviceSn     string
	token        string
	clients      map[*mirrorWSClient]struct{}
	codecJSON    []byte
	configPacket []byte
	onRequestIDR func()
}

type mirrorWSHub struct {
	mu       sync.Mutex
	listener net.Listener
	server   *http.Server
	port     int
	sessions map[string]*mirrorWSSession
}

var (
	defaultMirrorHub     *mirrorWSHub
	defaultMirrorHubOnce sync.Once
)

func getMirrorWSHub() *mirrorWSHub {
	defaultMirrorHubOnce.Do(func() {
		defaultMirrorHub = &mirrorWSHub{
			sessions: make(map[string]*mirrorWSSession),
		}
	})
	return defaultMirrorHub
}

func generateWSToken() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func (h *mirrorWSHub) ensureStartedLocked() error {
	if h.listener != nil && h.port > 0 {
		return nil
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return fmt.Errorf("启动投屏 WebSocket 服务失败: %w", err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/mirror", h.handleWS)
	srv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}
	h.listener = ln
	h.server = srv
	h.port = ln.Addr().(*net.TCPAddr).Port

	go func() {
		if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
			log.Printf("[MirrorWS] server stopped: %v", err)
		}
	}()
	log.Printf("[MirrorWS] Binary frame WebSocket server listening on 127.0.0.1:%d", h.port)
	return nil
}

// RegisterSession 为设备创建（或重置）二进制流会话，返回前端可连接的本地 WebSocket URL。
func (h *mirrorWSHub) RegisterSession(deviceSn string, onRequestIDR func()) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if err := h.ensureStartedLocked(); err != nil {
		return "", err
	}

	if old, ok := h.sessions[deviceSn]; ok {
		old.closeAllClients()
	}

	token := generateWSToken()
	h.sessions[deviceSn] = &mirrorWSSession{
		deviceSn:     deviceSn,
		token:        token,
		clients:      make(map[*mirrorWSClient]struct{}),
		onRequestIDR: onRequestIDR,
	}

	wsURL := fmt.Sprintf("ws://127.0.0.1:%d/mirror?deviceSn=%s&token=%s",
		h.port, url.QueryEscape(deviceSn), url.QueryEscape(token))
	return wsURL, nil
}

// UnregisterSession 注销设备会话并关闭全部客户端连接。
func (h *mirrorWSHub) UnregisterSession(deviceSn string) {
	h.mu.Lock()
	sess, ok := h.sessions[deviceSn]
	if ok {
		delete(h.sessions, deviceSn)
	}
	h.mu.Unlock()

	if sess != nil {
		sess.closeAllClients()
	}
}

func (h *mirrorWSHub) HasClients(deviceSn string) bool {
	h.mu.Lock()
	sess := h.sessions[deviceSn]
	h.mu.Unlock()
	if sess == nil {
		return false
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	return len(sess.clients) > 0
}

func (h *mirrorWSHub) PublishCodec(deviceSn, transport string, codecID, width, height, videoScale int) {
	h.mu.Lock()
	sess := h.sessions[deviceSn]
	h.mu.Unlock()
	if sess == nil {
		return
	}
	payload, err := json.Marshal(mirrorCodecPayload{
		Type:       "codec",
		Transport:  transport,
		CodecID:    codecID,
		Width:      width,
		Height:     height,
		VideoScale: videoScale,
	})
	if err != nil {
		return
	}
	sess.mu.Lock()
	sess.codecJSON = payload
	clients := sess.snapshotClientsLocked()
	sess.mu.Unlock()

	msg := mirrorWSMessage{msgType: websocket.TextMessage, data: payload, isCfg: true}
	for _, cl := range clients {
		enqueueWSClient(cl, msg)
	}
}

func (h *mirrorWSHub) PublishError(deviceSn, errMsg string) {
	h.mu.Lock()
	sess := h.sessions[deviceSn]
	h.mu.Unlock()
	if sess == nil {
		return
	}
	payload, err := json.Marshal(map[string]string{
		"type":  "error",
		"error": errMsg,
	})
	if err != nil {
		return
	}
	sess.mu.Lock()
	clients := sess.snapshotClientsLocked()
	sess.mu.Unlock()

	msg := mirrorWSMessage{msgType: websocket.TextMessage, data: payload, isCfg: true}
	for _, cl := range clients {
		enqueueWSClient(cl, msg)
	}
}

func encodeMirrorBinaryFrame(frameType byte, pts int64, width, height int, payload []byte) []byte {
	buf := make([]byte, mirrorBinaryHeader+len(payload))
	buf[0] = frameType
	if pts < 0 {
		pts = 0
	}
	binary.BigEndian.PutUint64(buf[1:9], uint64(pts))
	if width > 0 && width <= 65535 {
		binary.BigEndian.PutUint16(buf[9:11], uint16(width))
	}
	if height > 0 && height <= 65535 {
		binary.BigEndian.PutUint16(buf[11:13], uint16(height))
	}
	copy(buf[mirrorBinaryHeader:], payload)
	return buf
}

func (h *mirrorWSHub) PublishH264Frame(deviceSn string, payload []byte, isConfig, isKeyframe bool, width, height int, pts int64) bool {
	h.mu.Lock()
	sess := h.sessions[deviceSn]
	h.mu.Unlock()
	if sess == nil {
		return false
	}

	frameType := mirrorFrameDelta
	if isConfig {
		frameType = mirrorFrameConfig
	} else if isKeyframe {
		frameType = mirrorFrameKeyframe
	}
	packet := encodeMirrorBinaryFrame(frameType, pts, width, height, payload)

	sess.mu.Lock()
	if isConfig {
		sess.configPacket = packet
	}
	clients := sess.snapshotClientsLocked()
	sess.mu.Unlock()

	if len(clients) == 0 {
		return false
	}

	msg := mirrorWSMessage{
		msgType: websocket.BinaryMessage,
		data:    packet,
		isKey:   isKeyframe,
		isCfg:   isConfig,
	}
	for _, cl := range clients {
		enqueueWSClient(cl, msg)
	}
	return true
}

func (h *mirrorWSHub) PublishJPEGFrame(deviceSn string, jpegBytes []byte) bool {
	h.mu.Lock()
	sess := h.sessions[deviceSn]
	h.mu.Unlock()
	if sess == nil {
		return false
	}

	sess.mu.Lock()
	clients := sess.snapshotClientsLocked()
	sess.mu.Unlock()
	if len(clients) == 0 {
		return false
	}

	packet := encodeMirrorBinaryFrame(mirrorFrameJPEG, 0, 0, 0, jpegBytes)
	msg := mirrorWSMessage{
		msgType: websocket.BinaryMessage,
		data:    packet,
		isKey:   true,
	}
	for _, cl := range clients {
		enqueueWSClient(cl, msg)
	}
	return true
}

func enqueueWSClient(cl *mirrorWSClient, msg mirrorWSMessage) {
	select {
	case <-cl.closed:
		return
	default:
	}

	if msg.isCfg {
		select {
		case cl.send <- msg:
		default:
			drainNonConfigWSQueue(cl)
			select {
			case cl.send <- msg:
			default:
			}
		}
		return
	}

	if msg.isKey {
		if len(cl.send) >= 4 {
			drainNonConfigWSQueue(cl)
		}
		select {
		case cl.send <- msg:
		default:
			drainNonConfigWSQueue(cl)
			select {
			case cl.send <- msg:
			default:
			}
		}
		return
	}

	select {
	case cl.send <- msg:
	default:
		// 单个前端连接写入阻塞时不拖慢其他消费者；跳过后等待下一关键帧恢复
	}
}

func drainNonConfigWSQueue(cl *mirrorWSClient) {
	var configs []mirrorWSMessage
	for {
		select {
		case old := <-cl.send:
			if old.isCfg {
				configs = append(configs, old)
			}
		default:
			for _, cfg := range configs {
				select {
				case cl.send <- cfg:
				default:
				}
			}
			return
		}
	}
}

func (s *mirrorWSSession) snapshotClientsLocked() []*mirrorWSClient {
	if len(s.clients) == 0 {
		return nil
	}
	out := make([]*mirrorWSClient, 0, len(s.clients))
	for cl := range s.clients {
		out = append(out, cl)
	}
	return out
}

func (s *mirrorWSSession) closeAllClients() {
	s.mu.Lock()
	clients := s.snapshotClientsLocked()
	s.clients = make(map[*mirrorWSClient]struct{})
	s.mu.Unlock()

	for _, cl := range clients {
		cl.close()
	}
}

func (h *mirrorWSHub) handleWS(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	deviceSn := q.Get("deviceSn")
	token := q.Get("token")

	h.mu.Lock()
	sess := h.sessions[deviceSn]
	h.mu.Unlock()
	if sess == nil || sess.token != token {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	conn, err := mirrorWSUpgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("[MirrorWS] upgrade failed for %s: %v", deviceSn, err)
		return
	}
	if tcpConn, ok := conn.UnderlyingConn().(*net.TCPConn); ok {
		_ = tcpConn.SetNoDelay(true)
	}

	client := &mirrorWSClient{
		conn:   conn,
		send:   make(chan mirrorWSMessage, 64),
		closed: make(chan struct{}),
	}

	sess.mu.Lock()
	sess.clients[client] = struct{}{}
	codecJSON := sess.codecJSON
	configPacket := sess.configPacket
	onRequestIDR := sess.onRequestIDR
	sess.mu.Unlock()

	// 连接建立后立即补发缓存的 codec 与 SPS/PPS 配置，并触发一次 IDR，消除启动竞态
	if len(codecJSON) > 0 {
		enqueueWSClient(client, mirrorWSMessage{msgType: websocket.TextMessage, data: codecJSON, isCfg: true})
	}
	if len(configPacket) > 0 {
		enqueueWSClient(client, mirrorWSMessage{msgType: websocket.BinaryMessage, data: configPacket, isCfg: true})
	}
	if onRequestIDR != nil {
		onRequestIDR()
	}

	// 写循环
	go func() {
		defer func() {
			sess.mu.Lock()
			delete(sess.clients, client)
			sess.mu.Unlock()
			client.close()
		}()
		for {
			select {
			case <-client.closed:
				return
			case msg := <-client.send:
				_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if err := conn.WriteMessage(msg.msgType, msg.data); err != nil {
					return
				}
			}
		}
	}()

	// 读循环：接收前端控制指令（如解码器异常自愈时请求 IDR）
	defer func() {
		sess.mu.Lock()
		delete(sess.clients, client)
		sess.mu.Unlock()
		client.close()
	}()
	for {
		msgType, data, err := conn.ReadMessage()
		if err != nil {
			return
		}
		if msgType == websocket.TextMessage {
			var cmd struct {
				Type string `json:"type"`
			}
			if json.Unmarshal(data, &cmd) == nil && cmd.Type == "requestIDR" {
				sess.mu.Lock()
				req := sess.onRequestIDR
				sess.mu.Unlock()
				if req != nil {
					req()
				}
			}
		}
	}
}

func shutdownMirrorWSHub() {
	if defaultMirrorHub == nil {
		return
	}
	defaultMirrorHub.mu.Lock()
	sessions := make([]*mirrorWSSession, 0, len(defaultMirrorHub.sessions))
	for _, s := range defaultMirrorHub.sessions {
		sessions = append(sessions, s)
	}
	defaultMirrorHub.sessions = make(map[string]*mirrorWSSession)
	srv := defaultMirrorHub.server
	defaultMirrorHub.server = nil
	defaultMirrorHub.listener = nil
	defaultMirrorHub.port = 0
	defaultMirrorHub.mu.Unlock()

	for _, s := range sessions {
		s.closeAllClients()
	}
	if srv != nil {
		_ = srv.Close()
	}
}
